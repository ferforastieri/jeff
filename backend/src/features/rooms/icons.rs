use std::io::Cursor;

use base64::{engine::general_purpose::STANDARD, Engine as _};

use crate::errors::{bad_request, AppResult};

const MAX_ICON_BYTES: usize = 2_000_000;
/// Every category, tag and channel icon is stored as the same square PNG so
/// the sidebar, the header and the right panel always render the same size.
const ICON_SIZE: u32 = 256;

/// Validates an uploaded image and rewrites it as a square 256px PNG data URI.
/// The center of the image is kept, matching the square shown by the cropper.
pub fn clean_icon(value: &str) -> AppResult<String> {
    let icon = value.trim();
    if icon.is_empty() {
        return Ok(String::new());
    }
    let (head, encoded) = icon
        .split_once(";base64,")
        .ok_or_else(|| bad_request("O ícone precisa ser uma imagem."))?;
    if !head.starts_with("data:image/") {
        return Err(bad_request("O ícone precisa ser uma imagem."));
    }
    if icon.len() > MAX_ICON_BYTES {
        return Err(bad_request("O ícone é grande demais."));
    }
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| bad_request("A imagem do ícone é inválida."))?;
    let decoded = image::load_from_memory(&bytes)
        .map_err(|_| bad_request("A imagem do ícone não pôde ser lida."))?;
    let side = decoded.width().min(decoded.height());
    if side == 0 {
        return Err(bad_request("A imagem do ícone está vazia."));
    }
    let square = decoded.crop_imm(
        (decoded.width() - side) / 2,
        (decoded.height() - side) / 2,
        side,
        side,
    );
    let resized = square.resize_exact(ICON_SIZE, ICON_SIZE, image::imageops::FilterType::Lanczos3);
    let mut output = Cursor::new(Vec::new());
    resized
        .write_to(&mut output, image::ImageFormat::Png)
        .map_err(|_| bad_request("Não foi possível preparar o ícone."))?;
    Ok(format!(
        "data:image/png;base64,{}",
        STANDARD.encode(output.into_inner())
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(width: u32, height: u32) -> String {
        let image = image::RgbaImage::from_fn(width, height, |x, y| {
            image::Rgba([(x % 256) as u8, (y % 256) as u8, 120, 255])
        });
        let mut output = Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(image)
            .write_to(&mut output, image::ImageFormat::Png)
            .unwrap();
        format!(
            "data:image/png;base64,{}",
            STANDARD.encode(output.into_inner())
        )
    }

    #[test]
    fn normalizes_any_image_to_a_square_png() {
        let clean = clean_icon(&png(400, 200)).unwrap();
        let (_, encoded) = clean.split_once(";base64,").unwrap();
        let bytes = STANDARD.decode(encoded).unwrap();
        let decoded = image::load_from_memory(&bytes).unwrap();
        assert_eq!(decoded.width(), ICON_SIZE);
        assert_eq!(decoded.height(), ICON_SIZE);
        assert!(clean.starts_with("data:image/png;base64,"));
    }

    #[test]
    fn rejects_values_that_are_not_images() {
        assert!(clean_icon("https://example.com/icon.png").is_err());
        assert!(clean_icon("data:image/png;base64,not-base64").is_err());
        assert_eq!(clean_icon("  ").unwrap(), "");
    }
}

import { useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { Button } from "faang-ui";
import { ImageCropDialog } from "../onboarding/ImageCropDialog";

interface Props {
  value: string;
  onChange: (value: string) => void;
  placeholder: ReactNode;
  title: string;
  description: string;
  uploadLabel?: string;
  removeLabel?: string;
  disabled?: boolean;
}

const ACCEPT = "image/png,image/jpeg,image/webp";
const MAX_SIZE = 8 * 1024 * 1024;

/**
 * The same preview, upload and remove controls for category, tag and channel
 * images. "Enviar imagem" opens the file picker directly and the cropper then
 * opens with that image; the backend rewrites it to the canonical 256px PNG.
 */
export default function IconUploadField({
  value,
  onChange,
  placeholder,
  title,
  description,
  uploadLabel = "Enviar imagem",
  removeLabel = "Remover imagem",
  disabled = false,
}: Props) {
  const [open, setOpen] = useState(false);
  const [initialSrc, setInitialSrc] = useState<string>();
  const [error, setError] = useState("");
  const picker = useRef<HTMLInputElement>(null);

  function pick(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setError("Escolha uma imagem PNG, JPG ou WebP.");
      return;
    }
    if (file.size > MAX_SIZE) {
      setError("A imagem pode ter no máximo 8 MB.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const src = typeof reader.result === "string" ? reader.result : "";
      if (!src) {
        setError("Não foi possível ler a imagem.");
        return;
      }
      setError("");
      setInitialSrc(src);
      setOpen(true);
    };
    reader.onerror = () => setError("Não foi possível ler a imagem.");
    reader.readAsDataURL(file);
  }

  return (
    <>
      <div className="ws-icon-field">
        <span className="ws-icon-preview">
          {value ? <img src={value} alt="" draggable={false} /> : placeholder}
        </span>
        <div className="ws-icon-actions">
          <Button
            variant="default"
            size="sm"
            icon="upload"
            disabled={disabled}
            onClick={() => picker.current?.click()}
          >
            {uploadLabel}
          </Button>
          {value && !disabled ? (
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon="trash"
              aria-label={removeLabel}
              title={removeLabel}
              onClick={() => onChange("")}
            />
          ) : null}
          <input
            ref={picker}
            className="ws-icon-file"
            type="file"
            accept={ACCEPT}
            onChange={pick}
          />
        </div>
      </div>
      {error ? <p className="ws-error">{error}</p> : null}
      <ImageCropDialog
        open={open}
        title={title}
        description={description}
        placeholder={placeholder}
        initialSrc={initialSrc}
        initialView="fit"
        onClose={() => setOpen(false)}
        onSave={(image) => onChange(image)}
      />
    </>
  );
}

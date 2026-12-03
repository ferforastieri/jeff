use serde_json::Value;

/// Human-readable activity shown in the chat timeline. The frontend prefixes
/// the Jeff name, so these strings start with a verb.
pub fn tool_activity(name: &str, args: &Value) -> String {
    match name {
        "read" | "read_file" => format!(
            "leu `{}`",
            short(
                args["filePath"]
                    .as_str()
                    .or_else(|| args["path"].as_str())
                    .unwrap_or("arquivo")
            )
        ),
        "edit" | "edit_file" | "write" | "write_file" => format!(
            "editou `{}`",
            short(
                args["filePath"]
                    .as_str()
                    .or_else(|| args["path"].as_str())
                    .unwrap_or("arquivo")
            )
        ),
        "delete_file" => format!(
            "removeu `{}`",
            short(args["path"].as_str().unwrap_or("arquivo"))
        ),
        "search" | "grep" => format!(
            "pesquisou por `{}`",
            short(
                args["query"]
                    .as_str()
                    .or_else(|| args["pattern"].as_str())
                    .unwrap_or("")
            )
        ),
        "glob" => "procurou arquivos no repo".into(),
        "list" | "list_files" => "listou arquivos do repo".into(),
        "shell" => "executou um comando no repo".into(),
        "terminal_run" => "executou um comando no terminal".into(),
        "terminal_output" => "leu a saída do terminal".into(),
        "terminal_interrupt" => "interrompeu o comando no terminal".into(),
        "branch_switch" => format!(
            "mudou para a branch `{}`",
            short(args["name"].as_str().unwrap_or("branch"))
        ),
        "browser_open" | "browser_navigate" => "abriu o navegador".into(),
        "browser_read" | "browser_snapshot" => "leu a página no navegador".into(),
        "fetch_url" | "webfetch" => "consultou um link".into(),
        "task" => "delegou uma tarefa".into(),
        "todowrite" | "todoread" => "atualizou o plano".into(),
        "read_artifact" => "leu um anexo".into(),
        "search_history" => "consultou o histórico".into(),
        "search_memory" => "consultou a memória do repo".into(),
        "remember" => "salvou uma memória do repo".into(),
        "read_skill" => format!(
            "carregou a skill `{}`",
            short(args["name"].as_str().unwrap_or("skill"))
        ),
        "propose_skill" => format!(
            "propôs a skill `{}`",
            short(args["name"].as_str().unwrap_or("skill"))
        ),
        "mcp_list" => format!(
            "listou as ferramentas de `{}`",
            short(args["server"].as_str().unwrap_or("MCP"))
        ),
        "mcp_call" => format!(
            "usou a integração `{}`",
            short(args["server"].as_str().unwrap_or("MCP"))
        ),
        "ask_agent" => format!("pediu ajuda a outro Jeff"),
        "context_reset" => "iniciou um novo contexto".into(),
        "pin_message" => "fixou uma mensagem".into(),
        "unpin_message" => "desfixou uma mensagem".into(),
        "review_memories" => "revisou as memórias da conversa".into(),
        "delegate" => format!(
            "passou uma tarefa para @{}",
            short(args["agent"].as_str().unwrap_or("outro Jeff"))
        ),
        "email_list" | "email_read" => "consultou o e-mail".into(),
        "email_send" => "enviou um e-mail".into(),
        _ => "usou uma ferramenta".into(),
    }
}

fn short(value: &str) -> String {
    let value = value.trim().replace('\n', " ");
    if value.chars().count() <= 80 {
        value
    } else {
        format!("{}…", value.chars().take(79).collect::<String>())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn shell_never_leaks_the_raw_command() {
        let text = tool_activity("shell", &json!({"command":"rm -rf /"}));
        assert_eq!(text, "executou um comando no repo");
        assert!(!text.contains("rm -rf"));
    }

    #[test]
    fn file_activity_names_the_file() {
        assert_eq!(
            tool_activity("read_file", &json!({"path":"web/src/Chat.tsx"})),
            "leu `web/src/Chat.tsx`"
        );
    }
}

import { useEffect, useState } from "react";
import { Button } from "faang-ui/components/Button";
import { Field, FormStack, Input } from "faang-ui/components/Field";
import { api } from "../../shared/api";

export default function AcceptInvite({ token }: { token: string }) {
  const [info, setInfo] = useState<{ valid: boolean; role: string } | null>(null);
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api
      .inviteInfo(token)
      .then((value) => setInfo({ valid: value.valid, role: value.role }))
      .catch(() => setInfo({ valid: false, role: "" }));
  }, [token]);

  async function submit() {
    if (!email.trim().includes("@") || displayName.trim().length < 2 || password.length < 6) {
      setError("Informe seu nome, um e-mail válido e uma senha de pelo menos 6 caracteres.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api.acceptInvite(token, {
        email: email.trim(),
        password,
        displayName: displayName.trim(),
      });
      window.location.replace("/app/");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível aceitar o convite.");
      setBusy(false);
    }
  }

  if (!info) {
    return <main className="min-h-dvh bg-background-full" />;
  }

  if (!info.valid) {
    return (
      <main className="safe-screen flex min-h-dvh items-center justify-center bg-background-full p-4">
        <section className="w-full max-w-md rounded-[10px] border border-border-button-white bg-background-primary-default p-6 text-center">
          <h1 className="text-title-2-medium">Convite inválido</h1>
          <p className="mt-1 text-body-2-regular text-text-secondary">
            Ele pode ter expirado ou já ter sido usado. Peça um novo link ao admin do time.
          </p>
          <a className="mt-4 inline-block text-caption-1-medium text-accent-500" href="/app/">
            Ir para o login
          </a>
        </section>
      </main>
    );
  }

  return (
    <main className="safe-screen flex min-h-dvh items-center justify-center bg-background-full p-4">
      <section className="w-full max-w-md rounded-[10px] border border-border-button-white bg-background-primary-default p-6 shadow-2xl">
        <h1 className="text-title-2-medium">Entrar no time</h1>
        <p className="mt-1 text-body-2-regular text-text-secondary">
          Você foi convidado como <strong>{info.role === "admin" ? "dono" : "membro"}</strong>. Crie sua conta.
        </p>
        <FormStack className="mt-4">
          <Field label="Seu nome">
            <Input
              placeholder="Como o time te chama"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              autoFocus
            />
          </Field>
          <Field label="E-mail">
            <Input
              type="email"
              autoComplete="email"
              placeholder="voce@exemplo.com"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </Field>
          <Field label="Senha" example="Pelo menos 6 caracteres.">
            <Input
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void submit();
              }}
            />
          </Field>
        </FormStack>
        {error ? <p className="mt-3 text-caption-1-regular text-red-500">{error}</p> : null}
        <Button
          variant="primary"
          size="sm"
          block
          loading={busy}
          className="mt-4"
          onClick={() => void submit()}
        >
          Criar conta e entrar
        </Button>
      </section>
    </main>
  );
}

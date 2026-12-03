import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { Modal } from "@jeff/ui/app";
import { Button } from "@jeff/ui/app";
import { Field, Input } from "faang-ui";

interface PromptOptions {
  title: string;
  label?: string;
  message?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmLabel?: string;
}

type PromptFn = (options: PromptOptions) => Promise<string | null>;

const PromptContext = createContext<PromptFn>(async () => null);

export function PromptProvider({ children }: { children: ReactNode }) {
  const [options, setOptions] = useState<PromptOptions | null>(null);
  const [value, setValue] = useState("");
  const resolver = useRef<((value: string | null) => void) | null>(null);

  const prompt = useCallback<PromptFn>((next) => {
    setOptions(next);
    setValue(next.defaultValue ?? "");
    return new Promise<string | null>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  function close(result: string | null) {
    resolver.current?.(result);
    resolver.current = null;
    setOptions(null);
  }

  function confirm() {
    close(value.trim() ? value.trim() : null);
  }

  return (
    <PromptContext.Provider value={prompt}>
      {children}
      <Modal
        isOpen={Boolean(options)}
        onClose={() => close(null)}
        title={options?.title}
        description={options?.message}
        size="sm"
        bodyClassName="p-4"
        footer={
          <>
            <Button variant="secondary" onClick={() => close(null)}>Cancelar</Button>
            <Button variant="primary" disabled={!value.trim()} onClick={confirm}>
              {options?.confirmLabel ?? "Confirmar"}
            </Button>
          </>
        }
      >
        <Field label={options?.label ?? "Nome"}>
          <Input
            autoFocus
            value={value}
            placeholder={options?.placeholder}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && value.trim()) confirm();
            }}
          />
        </Field>
      </Modal>
    </PromptContext.Provider>
  );
}

export function usePrompt(): PromptFn {
  return useContext(PromptContext);
}

import { useEffect, useRef, useState } from "react";
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from "@codemirror/autocomplete";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  redo,
  undo,
} from "@codemirror/commands";
import {
  bracketMatching,
  foldGutter,
  indentOnInput,
  indentUnit,
} from "@codemirror/language";
import { highlightSelectionMatches, openSearchPanel, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState } from "@codemirror/state";
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import { editorTheme, languageExtension } from "../codemirror";
import { useSettings } from "../../settings/store";
import { useIsMobile } from "../../../shared/ui/useIsMobile";
import { useAI } from "../../providers/store";
import { useApp } from "../../../app/store";
import { api } from "../../../shared/api";

interface Props {
  path: string;
  value: string;
  language: string;
  projectId?: string;
  projectRoot?: string;
  readOnly?: boolean;
  line?: number;
  onCursorLine?: (line: number) => void;
  onCursorPosition?: (line: number, column: number) => void;
  onChange: (value: string) => void;
  onSave?: () => void;
  onRun?: () => void;
}

const themeCompartment = new Compartment();
const languageCompartment = new Compartment();
const editableCompartment = new Compartment();
const completionCompartment = new Compartment();

function completionExtension(enabled: boolean) {
  return autocompletion({
    override: enabled
      ? [
          async (context) => {
            const pos = context.pos;
            const prefix = context.state.doc.sliceString(Math.max(0, pos - 2500), pos);
            const suffix = context.state.doc.sliceString(pos, pos + 600);
            if (prefix.trim().length < 4) return null;
            try {
              const result = await api.aiComplete(
                { path: pathRef.current, language: languageRef.current, prefix, suffix },
              );
              const completion = result.completion.trimEnd();
              if (!completion) return null;
              return {
                from: pos,
                options: [{ label: "Sugestão de IA", type: "text", apply: completion }],
                validFor: /.*/,
              };
            } catch (error) {
              if (error instanceof Error) {
                notifyRef.current?.("error", `Autocomplete: ${error.message}`);
              }
              return null;
            }
          },
        ]
      : undefined,
  });
}

// The completion source reads current props through refs so the editor state
// never has to be rebuilt when the active file changes.
const pathRef = { current: "" };
const languageRef = { current: "" };
const notifyRef: { current: ((kind: "error", message: string) => void) | null } = { current: null };

export default function CodeEditor({
  path,
  value,
  language,
  readOnly = false,
  line,
  onCursorLine,
  onCursorPosition,
  onChange,
  onSave,
  onRun,
}: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const [ready, setReady] = useState(false);
  const theme = useSettings((state) => state.theme);
  const mobile = useIsMobile();
  const aiConfig = useAI((state) => state.config);
  const loadAI = useAI((state) => state.load);
  const notify = useApp((state) => state.notify);
  notifyRef.current = notify;
  pathRef.current = path;
  languageRef.current = language;
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onRunRef = useRef(onRun);
  const onCursorLineRef = useRef(onCursorLine);
  const onCursorPositionRef = useRef(onCursorPosition);
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onRunRef.current = onRun;
  onCursorLineRef.current = onCursorLine;
  onCursorPositionRef.current = onCursorPosition;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const publishCursor = (view: EditorView) => {
      const head = view.state.selection.main.head;
      const lineAt = view.state.doc.lineAt(head);
      const lineNumber = lineAt.number;
      const column = head - lineAt.from + 1;
      onCursorLineRef.current?.(lineNumber);
      onCursorPositionRef.current?.(lineNumber, column);
    };

    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          history(),
          foldGutter(),
          drawSelection(),
          dropCursor(),
          EditorState.allowMultipleSelections.of(true),
          indentOnInput(),
          indentUnit.of("  "),
          bracketMatching(),
          closeBrackets(),
          completionCompartment.of(completionExtension(Boolean(aiConfig?.autocomplete))),
          rectangularSelection(),
          crosshairCursor(),
          highlightActiveLine(),
          highlightSelectionMatches(),
          keymap.of([
            {
              key: "Mod-s",
              preventDefault: true,
              run: () => {
                onSaveRef.current?.();
                return true;
              },
            },
            {
              key: "Mod-Enter",
              run: () => {
                onRunRef.current?.();
                return true;
              },
            },
            ...closeBracketsKeymap,
            ...defaultKeymap,
            ...searchKeymap,
            ...historyKeymap,
            ...completionKeymap,
            indentWithTab,
          ]),
          themeCompartment.of(editorTheme(theme, mobile)),
          languageCompartment.of(languageExtension(language)),
          editableCompartment.of([
            EditorState.readOnly.of(readOnly),
            EditorView.editable.of(!readOnly),
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString());
            if (update.docChanged || update.selectionSet) publishCursor(update.view);
          }),
        ],
      }),
    });
    viewRef.current = view;
    publishCursor(view);
    setReady(true);

    window.dispatchEvent(new CustomEvent("jeff:diagnostics", { detail: { path: pathRef.current, items: [] } }));

    return () => {
      setReady(false);
      viewRef.current = null;
      view.destroy();
      window.dispatchEvent(new CustomEvent("jeff:diagnostics", { detail: { path: pathRef.current, items: [] } }));
    };
    // The editor is created once; changing props reconfigures it below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !ready) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    view.dispatch({ changes: { from: 0, to: current.length, insert: value } });
  }, [ready, value]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: themeCompartment.reconfigure(editorTheme(theme, mobile)) });
  }, [mobile, theme, ready]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: languageCompartment.reconfigure(languageExtension(language)) });
  }, [language, ready]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: editableCompartment.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    });
  }, [readOnly, ready]);

  useEffect(() => {
    if (!aiConfig) void loadAI();
  }, [aiConfig, loadAI]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: completionCompartment.reconfigure(completionExtension(Boolean(aiConfig?.autocomplete))),
    });
  }, [aiConfig?.autocomplete, ready]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !ready || !line || line < 1) return;
    const target = view.state.doc.line(Math.min(line, view.state.doc.lines));
    view.dispatch({
      selection: { anchor: target.from },
      effects: EditorView.scrollIntoView(target.from, { y: "center" }),
    });
    view.focus();
  }, [line, ready]);

  useEffect(() => {
    const handleCommand = (event: Event) => {
      const command = (event as CustomEvent<{ command?: string }>).detail?.command;
      const view = viewRef.current;
      if (!command || !view) return;
      if (command === "save") {
        onSaveRef.current?.();
      } else if (command === "run") {
        onRunRef.current?.();
      } else if (command === "undo") {
        undo(view);
      } else if (command === "redo") {
        redo(view);
      } else if (command === "actions.find") {
        openSearchPanel(view);
      }
    };
    window.addEventListener("jeff:editor-command", handleCommand);
    return () => window.removeEventListener("jeff:editor-command", handleCommand);
  }, []);

  return <div ref={hostRef} className="h-full min-h-0 w-full overflow-hidden" />;
}

import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { sql } from "@codemirror/lang-sql";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import type { Theme } from "../settings/store";

export const CODE_FONT_FAMILY =
  "'JetBrains Mono Variable', 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace";

export function codeLineHeight(fontSize: number): number {
  return Math.round(fontSize * 1.35);
}

const lightHighlight = HighlightStyle.define([
  { tag: tags.comment, color: "#5C5C58", fontStyle: "italic" },
  { tag: [tags.keyword, tags.modifier, tags.operatorKeyword], color: "#9A5B12" },
  { tag: [tags.controlKeyword, tags.moduleKeyword, tags.definitionKeyword], color: "#9A5B12" },
  { tag: [tags.string, tags.attributeValue, tags.regexp], color: "#3E7A45" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "#A05A18" },
  { tag: [tags.typeName, tags.className, tags.tagName], color: "#2F6E76" },
  { tag: tags.function(tags.variableName), color: "#2E6A3A" },
  { tag: [tags.propertyName, tags.attributeName], color: "#2F6E76" },
  { tag: tags.invalid, color: "#B42318" },
]);

const darkHighlight = HighlightStyle.define([
  { tag: tags.comment, color: "#647882", fontStyle: "italic" },
  { tag: [tags.keyword, tags.modifier], color: "#00B1FF", fontStyle: "italic" },
  { tag: [tags.controlKeyword, tags.moduleKeyword], color: "#9696FF", fontStyle: "italic" },
  { tag: tags.operatorKeyword, color: "#FF7878" },
  { tag: [tags.string, tags.attributeValue], color: "#AAE682" },
  { tag: [tags.regexp, tags.escape], color: "#DBD4BA" },
  { tag: [tags.number, tags.bool, tags.atom], color: "#FFB482" },
  { tag: tags.null, color: "#FF7878" },
  { tag: [tags.typeName, tags.className], color: "#00DCDC" },
  { tag: tags.tagName, color: "#FF7878" },
  { tag: [tags.propertyName, tags.attributeName], color: "#C8C8C8" },
  { tag: tags.function(tags.variableName), color: "#00DCDC" },
  { tag: [tags.variableName, tags.definition(tags.variableName)], color: "#FFDC96" },
  { tag: tags.operator, color: "#FF7878" },
  { tag: [tags.punctuation, tags.bracket, tags.separator], color: "#C8C8C8" },
  { tag: tags.invalid, color: "#F05050" },
]);

export function editorTheme(theme: Theme, mobile: boolean): Extension {
  const dark = theme === "dark";
  const fontSize = mobile ? 12 : 14;
  const lineHeight = codeLineHeight(fontSize);
  const background = dark ? "#000000" : "#F7F8F5";
  const foreground = dark ? "#C8C8C8" : "#22251F";
  const gutter = dark ? "#3C3C3C" : "#6F6F6A";
  const selection = dark ? "#96969659" : "#EBD4F2";
  const activeLine = dark ? "#9696961A" : "#EEF1EA";

  return [
    EditorView.theme(
      {
        "&": {
          height: "100%",
          backgroundColor: background,
          color: foreground,
          fontSize: `${fontSize}px`,
        },
        ".cm-scroller": {
          fontFamily: CODE_FONT_FAMILY,
          lineHeight: `${lineHeight}px`,
          overflow: "auto",
        },
        ".cm-content": {
          caretColor: dark ? "#FF50FF" : "#9D3BB5",
          padding: "6px 0 14px",
        },
        ".cm-gutters": {
          backgroundColor: background,
          color: gutter,
          border: "none",
          minWidth: mobile ? "2.2rem" : "2.8rem",
        },
        ".cm-lineNumbers .cm-gutterElement": {
          padding: "0 8px 0 12px",
        },
        ".cm-activeLine": { backgroundColor: activeLine },
        ".cm-activeLineGutter": { backgroundColor: activeLine, color: foreground },
        "&.cm-focused .cm-cursor": {
          borderLeftColor: dark ? "#FF50FF" : "#9D3BB5",
          borderLeftWidth: "2px",
        },
        "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
          backgroundColor: selection,
        },
        ".cm-matchingBracket": {
          backgroundColor: dark ? "#505050" : "#DDE2D8",
          outline: "none",
        },
        ".cm-tooltip": {
          backgroundColor: dark ? "#141414" : "#FFFFFF",
          border: `1px solid ${dark ? "#3C3C3C" : "#D7DDD2"}`,
          color: foreground,
        },
        ".cm-tooltip-autocomplete ul li[aria-selected]": {
          backgroundColor: dark ? "#282828" : "#F3E4F7",
          color: foreground,
        },
        "&.cm-editor.cm-focused": { outline: "none" },
      },
      { dark },
    ),
    syntaxHighlighting(dark ? darkHighlight : lightHighlight),
  ];
}

export function languageExtension(language: string): Extension {
  switch (language.toLowerCase()) {
    case "javascript":
    case "jsx":
    case "mjs":
    case "cjs":
      return javascript({ jsx: true });
    case "typescript":
      return javascript({ typescript: true });
    case "tsx":
      return javascript({ typescript: true, jsx: true });
    case "json":
    case "jsonc":
      return json();
    case "sql":
      return sql();
    default:
      return [];
  }
}

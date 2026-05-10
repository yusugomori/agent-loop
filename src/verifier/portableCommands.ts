import { shellQuote } from "../utils/exec.js";

export type FileTextCheckCommandInput = {
  filePath: string;
  text: string;
  shouldContain: boolean;
  match?: "text" | "line";
};

const FILE_TEXT_CHECK_SCRIPT = [
  'const fs=require("node:fs");',
  "const [mode,text,file]=process.argv.slice(1);",
  'const body=fs.readFileSync(file,"utf8");',
  "const found=body.includes(text);",
  "const lineFound=body.split(/\\r?\\n/).includes(text);",
  'process.exit((mode==="contains"?found:mode==="line"?lineFound:!found)?0:1);'
].join("");

const DIFF_NAME_ONLY_SCRIPT = [
  'const {execFileSync}=require("node:child_process");',
  "const expected=process.argv.slice(1).sort();",
  'const output=execFileSync("git",["diff","--name-only"],{encoding:"utf8"});',
  "const actual=output.split(/\\r?\\n/).filter(Boolean).sort();",
  "const ok=actual.length===expected.length&&actual.every((value,index)=>value===expected[index]);",
  "process.exit(ok?0:1);"
].join("");

const STDIN_TEXT_CHECK_SCRIPT = [
  'const needle=process.argv[1]??"";',
  'let body="";',
  'process.stdin.setEncoding("utf8");',
  'process.stdin.on("data",(chunk)=>body+=chunk);',
  'process.stdin.on("end",()=>process.exit(body.includes(needle)?0:1));'
].join("");

export function fileTextCheckCommand(input: FileTextCheckCommandInput): string {
  return [
    "node",
    "-e",
    shellQuote(FILE_TEXT_CHECK_SCRIPT),
    "--",
    input.match === "line" ? "line" : input.shouldContain ? "contains" : "excludes",
    shellQuote(input.text),
    shellQuote(input.filePath)
  ].join(" ");
}

export function diffNameOnlyCommand(filePaths: string[]): string {
  return [
    "node",
    "-e",
    shellQuote(DIFF_NAME_ONLY_SCRIPT),
    "--",
    ...filePaths.map((filePath) => shellQuote(filePath))
  ].join(" ");
}

export function stdinTextCheckCommand(text: string): string {
  return ["node", "-e", shellQuote(STDIN_TEXT_CHECK_SCRIPT), "--", shellQuote(text)].join(" ");
}

export function agentLoopHelpTextCheckCommand(subcommand: string, text: string): string {
  return [
    "node",
    shellQuote("dist/cli.js"),
    shellQuote(subcommand),
    "--help",
    "|",
    stdinTextCheckCommand(text)
  ].join(" ");
}

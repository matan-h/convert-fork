import type { FileData, FileFormat, FormatHandler } from "../FormatHandler.ts";
import Formats from "src/Formats.ts";
import { changeExt, ownedBytes } from "src/common/index.ts";
import type { ConvertContext } from "src/ui/ProgressStore.ts";
import { python2html } from "./htmlWrapper/python2html.ts";
import { wasm2html } from "./htmlWrapper/wasm2html.ts";
import { holyc2html } from "./htmlWrapper/holyc2html.ts";
import { java2html } from "./htmlWrapper/java2html.ts";
import { ruby2html } from "./htmlWrapper/ruby2html.ts";
import { lua2html } from "./htmlWrapper/lua2html.ts";
import { php2html } from "./htmlWrapper/php2html.ts";
import { go2html } from "./htmlWrapper/go2html.ts";

class htmlWrapperHandler implements FormatHandler {
  public readonly name = "htmlWrapper";
  public supportedFormats = [
    Formats.HTML.builder("html").to(),

    Formats.PYTHON.builder("py").from(),
    Formats.WASM.builder("wasm:exe").from(),
    Formats.HOLYC.builder("hc").from(),
    Formats.JAVA.builder("java").from(),
    Formats.RUBY.builder("ruby").from(),
    Formats.LUA.builder("lua").from(),
    Formats.PHP.builder("php").from(),
    Formats.GO.builder("go").from(),
  ];
  public ready = false;
  public abortable = true;

  async init() {
    this.ready = true;
  }

  async doConvert(
    inputFiles: FileData[],
    inputFormat: FileFormat,
    outputFormat: FileFormat,
    ctx?: ConvertContext,
  ): Promise<FileData[]> {
    const encoder = new TextEncoder();
    const outputFiles: FileData[] = [];

    for (const inputFile of inputFiles) {
      await ctx?.checkpoint();
      const bytes = ownedBytes(inputFile.bytes);

      let html: string;
      if (inputFormat.internal === "py") {
        html = python2html(bytes, inputFile.name);
      } else if (inputFormat.internal === "wasm") {
        html = wasm2html(bytes, inputFile.name);
      } else if (inputFormat.internal === "hc") {
        html = holyc2html(bytes, inputFile.name);
      } else if (inputFormat.internal === "java") {
        html = java2html(bytes, inputFile.name);
      } else if (inputFormat.internal === "ruby") {
        html = ruby2html(bytes, inputFile.name);
      } else if (inputFormat.internal === "lua") {
        html = lua2html(bytes, inputFile.name);
      } else if (inputFormat.internal === "php") {
        html = php2html(bytes, inputFile.name);
      } else if (inputFormat.internal === "go") {
        html = await go2html(bytes, inputFile.name);
      }
      
      else {
        throw new Error(`Unsupported input format: ${inputFormat.name}`);
      }

      outputFiles.push({
        name: changeExt(inputFile.name, outputFormat.extension),
        bytes: encoder.encode(html),
      });
    }

    return outputFiles;
  }
}

export default htmlWrapperHandler;

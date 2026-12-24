import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const { runCommand } = vi.hoisted(() => ({ runCommand: vi.fn() }));
vi.mock("../../../scripts/spawn-command.mjs", () => ({ runCommand }));

import { extractPrebuiltArchive } from "../../../scripts/prebuilt-binary-extract.mjs";

const temporaryDirectories: string[] = [];

afterEach(() => {
  runCommand.mockReset();
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("extractPrebuiltArchive", () => {
  it("Windows zip 解压显式加载 PSHOME 的 Archive 模块，绕过被污染的 PSModulePath", () => {
    const extractDir = mkdtempSync(join(tmpdir(), "zcode-prebuilt-extract-"));
    temporaryDirectories.push(extractDir);
    const originalPlatform = process.platform;
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    try {
      extractPrebuiltArchive({
        archivePath: "C:\\work\\a'b.zip",
        archiveExt: "zip",
        extractDir,
        cwd: process.cwd(),
      });
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
    }

    expect(runCommand).toHaveBeenCalledTimes(1);
    const [command, args] = runCommand.mock.calls[0] as [string, string[]];
    expect(command).toBe("powershell.exe");
    const script = args.at(-1) ?? "";
    expect(script).toContain(
      "Import-Module -Name ([IO.Path]::Combine($PSHOME,'Modules','Microsoft.PowerShell.Archive','Microsoft.PowerShell.Archive.psd1'))",
    );
    expect(script).toContain("Expand-Archive");
    expect(script).toContain("a''b.zip");
  });
});

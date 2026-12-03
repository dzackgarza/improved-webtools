"""Package the locked TypeScript plugin and shared MCP shim as Bun bundles."""

import shutil
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

from hatchling.builders.hooks.plugin.interface import BuildHookInterface


class CustomBuildHook(BuildHookInterface):
    def initialize(self, version, build_data):
        root = Path(self.root)
        source = root / "plugin-source"
        if not source.is_dir():
            source = root.parent
        if self.target_name == "sdist":
            for name in ("src", "package.json", "bun.lock"):
                build_data["force_include"][str(source / name)] = (
                    f"plugin-source/{name}"
                )
            return
        bun = shutil.which("bun")
        if bun is None:
            raise FileNotFoundError("Bun is required to build the MCP runtime bundles")
        runtime = root / "_improved_webtools_runtime"
        with TemporaryDirectory() as directory:
            staging = Path(directory)
            plugin = staging / "plugin"
            shim = staging / "shim"
            plugin.mkdir()
            shim.mkdir()
            shutil.copytree(source / "src", plugin / "src")
            for name in ("package.json", "bun.lock"):
                shutil.copy2(source / name, plugin / name)
                shutil.copy2(root / name, shim / name)
            for package in (plugin, shim):
                subprocess.run(
                    [
                        bun,
                        "install",
                        "--production",
                        "--frozen-lockfile",
                        "--ignore-scripts",
                    ],
                    cwd=package,
                    check=True,
                )
            (runtime / "src").mkdir(parents=True, exist_ok=True)
            subprocess.run(
                [
                    bun,
                    "build",
                    "--target=bun",
                    "--outfile",
                    str(runtime / "src/index.js"),
                    "src/index.ts",
                ],
                cwd=plugin,
                check=True,
            )
            subprocess.run(
                [
                    bun,
                    "build",
                    "--target=bun",
                    "--outfile",
                    str(runtime / "run-tool.js"),
                    "node_modules/@dzackgarza/opencode-plugin-mcp-shim/run-tool.ts",
                ],
                cwd=shim,
                check=True,
            )
        for name in ("run-tool.js", "src/index.js"):
            build_data["force_include"][str(runtime / name)] = f"{runtime.name}/{name}"

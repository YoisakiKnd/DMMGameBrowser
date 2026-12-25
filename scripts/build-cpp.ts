import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";

const mode = process.argv[2] ?? "Release";
const withCef = process.argv.includes("--cef");

function pickTool(name: string, preferredMacPaths: string[]): string {
  if (process.platform === "darwin" && process.arch === "arm64") {
    for (const p of preferredMacPaths) {
      if (existsSync(p)) return p;
    }
  }
  return name;
}

const cmake = pickTool("cmake", ["/opt/homebrew/bin/cmake"]);
const ctest = pickTool("ctest", ["/opt/homebrew/bin/ctest"]);
const ninja = pickTool("ninja", ["/opt/homebrew/bin/ninja"]);

function run(cmd: string, args: string[]) {
  const res = spawnSync(cmd, args, { stdio: "inherit" });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

if (mode === "test") {
  run(ctest, ["--test-dir", "build", "--output-on-failure"]);
  process.exit(0);
}

const buildType = mode === "Debug" ? "Debug" : "Release";

const configureArgs = [
  "-S",
  ".",
  "-B",
  "build",
  "-G",
  "Ninja",
  `-DCMAKE_MAKE_PROGRAM=${ninja}`,
  `-DCMAKE_BUILD_TYPE=${buildType}`,
];

if (process.platform === "win32" && (withCef || process.env.VCINSTALLDIR)) {
  configureArgs.push("-DCMAKE_C_COMPILER=cl", "-DCMAKE_CXX_COMPILER=cl");
}

if (withCef) {
  configureArgs.push("-DDGB_BUILD_CEF_ENGINE=ON");
  if (!process.env.CEF_ROOT && existsSync("third_party/cef/CMakeLists.txt")) {
    const posixCwd = process.cwd().replace(/\\/g, "/");
    configureArgs.push(`-DCEF_ROOT=${posixCwd}/third_party/cef`);
  }
}

run(cmake, configureArgs);
run(cmake, ["--build", "build"]);

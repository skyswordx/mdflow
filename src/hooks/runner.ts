import { spawn } from "node:child_process"

export async function runHookCommands(
  stage: string,
  commands: string[],
  cwd: string,
): Promise<void> {
  for (const cmd of commands) {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(cmd, {
        cwd,
        shell: true,
        stdio: "inherit",
      })
      child.on("error", (err) => reject(new Error(`[hook:${stage}] failed to start "${cmd}": ${err.message}`)))
      child.on("close", (code) => {
        if (code === 0) resolve()
        else reject(new Error(`[hook:${stage}] command "${cmd}" exited with code ${code}`))
      })
    })
  }
}

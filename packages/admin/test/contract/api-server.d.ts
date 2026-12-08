declare module '@ayumi-cx/api/server' {
  export interface RunningServer {
    readonly port: number
    readonly origin: string
    close(): Promise<void>
  }
  export interface ServerOptions {
    readonly variables: Readonly<Record<string, string | undefined>>
    readonly logSink?: { write(line: string): void }
  }
  export function startServer(options: ServerOptions): Promise<RunningServer>
}

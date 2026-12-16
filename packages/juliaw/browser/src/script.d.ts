import type { Loaded, JuliaError, Progress } from "@julialang/juliaw"

declare global {
  interface Window {
    readonly juliaw: Promise<Loaded>
  }
  interface WindowEventMap {
    "juliaw:progress": CustomEvent<Progress>
    "juliaw:ready": CustomEvent<Loaded>
    "juliaw:error": CustomEvent<JuliaError>
  }
}

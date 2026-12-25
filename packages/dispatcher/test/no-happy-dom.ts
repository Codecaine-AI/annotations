/** The repo root preloads happy-dom for the Scene tests. This package speaks HTTP and SSE, so it needs Bun's own fetch and streams back. */
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();

import { withLocalTracing } from "@ocean/shared/relayTracing";

/** Times a local HTTP handler's work under the request's own tracer. */
export const traceLocalHandlerWork = withLocalTracing;

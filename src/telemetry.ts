import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { opentelemetry } from "@elysiajs/opentelemetry";
import {
  BatchSpanProcessor,
  type SpanProcessor,
} from "@opentelemetry/sdk-trace-base";

// @elysiajs/opentelemetry records every header and body, root keys and signatures included
const Private = /^http\.(request|response)\.(header\.|body$|cookie$)/;

const scrub: SpanProcessor = {
  onStart: () => {},
  onEnd: (span) => {
    const attributes = span.attributes as Record<string, unknown>;
    for (const key of Object.keys(attributes)) {
      if (Private.test(key)) delete attributes[key];
    }
  },
  forceFlush: async () => {},
  shutdown: async () => {},
};

export const telemetry = opentelemetry({
  serviceName: process.env.OTEL_SERVICE_NAME ?? "kite",
  spanProcessors: [scrub, new BatchSpanProcessor(new OTLPTraceExporter())],
});

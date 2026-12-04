import {
  BatchSpanProcessor,
  type SpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { opentelemetry } from "@elysiajs/opentelemetry";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { env } from "./shared/env";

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

const serviceName = env.OTEL_SERVICE_NAME ?? "kite";

process.env.OTEL_METRICS_EXPORTER ??= "otlp";

export const sdk = new NodeSDK({
  serviceName,
  spanProcessors: [scrub, new BatchSpanProcessor(new OTLPTraceExporter())],
});

sdk.start();

export const telemetry = opentelemetry({ serviceName });

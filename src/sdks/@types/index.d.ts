type Caip2Namespace = "eip155" | "stellar" | "gno";
type Caip2Id =
  | `eip155:${number}`
  | "stellar:testnet"
  | "stellar:pubnet"
  | "gno:onyx-1"
  | "gno:gnoland-1";

type HttpResponse<T = unknown, H = Record<string, unknown>> = {
  isOk: boolean;
  data?: T;
  headers?: H;
  statusCode?: number;
};

type SdkOptions = {
  variables: {
    [k: string]: string | null;
  };
};

import { Digits, ChainAddress, UuidIdParams, PageQuery, Uuid } from "../schema";
import { ApiKeyScope, FeeType, QuoteChannel } from "../../shared/constants";
import { FeeService } from "../../services/Fee.service";
import { HttpError } from "../../shared/errors";
import { models } from "../models";
import { Elysia } from "elysia";
import { Auth } from "../middlewares/auth";
import { t } from "../schema";
import { type TSchema } from "@sinclair/typebox";

const feeService = new FeeService();

const Scalar = t.Union([t.String(), t.Number(), t.Boolean()]);
const EqIn = <T extends TSchema>(schema: T) => {
  return t.Object(
    { _eq: t.Optional(schema), _in: t.Optional(t.Array(schema)) },
    { additionalProperties: false },
  );
};

const Currency = t.Object(
  { contractAddress: t.Optional(EqIn(ChainAddress)) },
  { additionalProperties: false },
);

const Condition = t.Object(
  {
    customer: t.Optional(t.Record(t.String(), EqIn(Scalar))),
    sourceCurrency: t.Optional(Currency),
    targetCurrency: t.Optional(Currency),
    channel: t.Optional(EqIn(t.Enum(QuoteChannel))),
    sourceAmount: t.Optional(
      t.Object(
        {
          _eq: t.Optional(Digits),
          _gt: t.Optional(Digits),
          _gte: t.Optional(Digits),
          _lt: t.Optional(Digits),
          _lte: t.Optional(Digits),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

const FeeFields = {
  label: t.String({
    minLength: 1,
    maxLength: 120,
  }),
  type: t.Enum(FeeType),
  value: Digits,
  minAmountToCharge: t.Optional(t.Union([Digits, t.Null()])),
  maxAmountToCharge: t.Optional(t.Union([Digits, t.Null()])),
  condition: Condition,
  feeAddress: t.Optional(t.Union([ChainAddress, t.Null()])),
};

type FeeInput = {
  type?: FeeType;
  value?: string;
  minAmountToCharge?: string | null;
  maxAmountToCharge?: string | null;
};

const toBigInts = (input: FeeInput) => {
  const value = input.value === undefined ? undefined : BigInt(input.value);

  if (input.type === FeeType.Variable && !!value && value > 10000n) {
    throw new HttpError(
      400,
      "BadRequest",
      "A variable fee cannot exceed 10000 basis points",
    );
  }

  const n = (v: Maybe<string>) => (typeof v === "string" ? BigInt(v) : v);

  return {
    value,
    minAmountToCharge: n(input.minAmountToCharge),
    maxAmountToCharge: n(input.maxAmountToCharge),
  };
};

export const feeRoutes = new Elysia({ name: "FeesRoute" })
  .use(Auth.plugin)
  .use(models)
  .get(
    "/fees",
    ({ actor, query }) => {
      return feeService.getFees({
        ...query,
        appId: actor.appId ?? null,
      });
    },
    {
      query: t.Object({
        chainId: t.Optional(Uuid),
        q: t.Optional(t.String({ maxLength: 100 })),
        ...PageQuery,
      }),
      response: {
        200: "FeePage",
      },
      beforeHandle: Auth.access({ scope: ApiKeyScope.FeeRead }),
      detail: {
        operationId: "fees.list",
        tags: ["Fees"],
        summary: "List fees",
      },
    },
  )
  .post(
    "/fees",
    async ({ actor, body, set }) => {
      const amounts = toBigInts(body);
      const created = await feeService.createFee({
        ...body,
        ...amounts,
        value: amounts.value!,
        appId: actor.appId ?? null,
      });

      set.status = 201;
      return created;
    },
    {
      parse: "json",
      body: t.Object({
        chainId: Uuid,
        ...FeeFields,
      }),
      response: {
        201: "Fee",
      },
      beforeHandle: Auth.access({ scope: ApiKeyScope.FeeWrite }),
      detail: {
        operationId: "fees.create",
        tags: ["Fees"],
        summary: "Create a fee",
      },
    },
  )
  .get(
    "/fees/:id",
    async ({ actor, params }) => {
      const fee = await feeService.getFee(actor.appId ?? null, params.id);
      if (!fee) throw new HttpError(404, "NotFound", "Fee not found");
      return fee;
    },
    {
      params: UuidIdParams,
      response: {
        200: "FeeWithChain",
      },
      beforeHandle: Auth.access({ scope: ApiKeyScope.FeeRead }),
      detail: {
        operationId: "fees.get",
        tags: ["Fees"],
        summary: "Get a fee",
      },
    },
  )
  .patch(
    "/fees/:id",
    async ({ actor, params, body }) => {
      const fee = await feeService.updateFee(actor.appId ?? null, params.id, {
        ...body,
        ...toBigInts(body),
      });

      if (!fee) throw new HttpError(404, "NotFound", "Fee not found");
      return fee;
    },
    {
      params: UuidIdParams,
      parse: "json",
      body: t.Partial(t.Object(FeeFields)),
      response: {
        200: "Fee",
      },
      beforeHandle: Auth.access({ scope: ApiKeyScope.FeeWrite }),
      detail: {
        operationId: "fees.update",
        tags: ["Fees"],
        summary: "Update a fee",
      },
    },
  )
  .delete(
    "/fees/:id",
    async ({ actor, params }) => {
      const fee = await feeService.deleteFee(actor.appId ?? null, params.id);
      if (!fee) throw new HttpError(404, "NotFound", "Fee not found");
      return fee;
    },
    {
      params: UuidIdParams,
      response: {
        200: "Fee",
      },
      beforeHandle: Auth.access({ scope: ApiKeyScope.FeeDelete }),
      detail: {
        operationId: "fees.delete",
        tags: ["Fees"],
        summary: "Delete a fee",
      },
    },
  );

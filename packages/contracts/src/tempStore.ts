import * as Schema from "effect/Schema";
import { IsoDateTime, NonNegativeInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const TempItemId = TrimmedNonEmptyString.pipe(Schema.brand<"TempItemId">("TempItemId"));
export type TempItemId = typeof TempItemId.Type;

export const TempItemStatus = Schema.Literals(["unreviewed", "kept"]);
export type TempItemStatus = typeof TempItemStatus.Type;

export const TempItem = Schema.Struct({
  id: TempItemId,
  name: Schema.String,
  source: Schema.String,
  path: Schema.String,
  createdAt: IsoDateTime,
  sizeBytes: NonNegativeInt,
  threadId: Schema.NullOr(ThreadId),
  status: TempItemStatus,
});
export type TempItem = typeof TempItem.Type;

export const TempListInput = Schema.Struct({});
export type TempListInput = typeof TempListInput.Type;

export const TempListResult = Schema.Struct({
  items: Schema.Array(TempItem),
});
export type TempListResult = typeof TempListResult.Type;

export const TempKeepInput = Schema.Struct({
  id: TempItemId,
});
export type TempKeepInput = typeof TempKeepInput.Type;

export const TempRemoveInput = Schema.Struct({
  id: TempItemId,
});
export type TempRemoveInput = typeof TempRemoveInput.Type;

export class TempItemNotFoundError extends Schema.TaggedError<TempItemNotFoundError>()(
  "TempItemNotFoundError",
  {
    id: TempItemId,
  },
) {
  override get message(): string {
    return `Temp item ${this.id} was not found.`;
  }
}

export class TempItemOperationError extends Schema.TaggedError<TempItemOperationError>()(
  "TempItemOperationError",
  {
    operation: Schema.Literals(["create", "list", "keep", "remove", "refresh-size"]),
    id: Schema.optional(TempItemId),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Temp operation '${this.operation}' failed${this.id === undefined ? "" : ` for ${this.id}`}.`;
  }
}

export type TempError = TempItemNotFoundError | TempItemOperationError;

import * as S from "effect/Schema";
import * as Struct from "effect/Struct";
import {
  accountSchema,
  categorySchema,
  entrySchema,
  ruleSchema,
  tabSchema,
  proofSchema,
} from "@otter/contracts/accounting";

export const account = S.decodeUnknownSync(
  S.NullOr(
    accountSchema.mapFields(Struct.omit(["id", "balanceMinor", "entryCount", "lastBookedOn"])),
  ),
);
export const category = S.decodeUnknownSync(
  S.NullOr(categorySchema.mapFields(Struct.omit(["id"]))),
);
export const line = S.decodeUnknownSync(
  S.NullOr(
    entrySchema.mapFields(
      Struct.pick(["accountId", "bookedOn", "amountMinor", "description", "counterparty"]),
    ),
  ),
);
export const layer = S.decodeUnknownSync(
  entrySchema
    .mapFields(
      Struct.pick([
        "merchant",
        "categoryId",
        "splits",
        "note",
        "tags",
        "pairedWith",
        "ruleId",
        "proofIds",
        "proofMark",
        "tabId",
      ]),
    )
    .mapFields(Struct.map(S.optional)),
);
export const imported = S.decodeUnknownSync(S.NullOr(S.Struct({ name: S.String, added: S.Int })));
export const tab = S.decodeUnknownSync(
  S.NullOr(tabSchema.mapFields(Struct.pick(["name", "kind", "archived"]))),
);
export const recurring = S.decodeUnknownSync(
  S.NullOr(S.Struct({ off: S.Literal(true), name: S.String })),
);
export const rule = S.decodeUnknownSync(
  S.NullOr(S.declare(S.is(ruleSchema.mapFields(Struct.omit(["id"]))))),
);
export const proof = S.decodeUnknownSync(
  S.NullOr(S.Struct({ says: S.optional(proofSchema.fields.says) })),
);

import * as S from "effect/Schema";
import type * as Stream from "effect/Stream";
import type { Rpc, RpcGroup } from "effect/rpc";

export const array = <A extends S.Top>(item: A) => S.mutable(S.Array(item));

type ParametersOf<P> = [P] extends [void] ? [] : undefined extends P ? [params?: P] : [params: P];
type Answer<A> = A extends Stream.Stream<infer Item, infer _Error> ? Item[] : A;

export type Calls<Group> = {
  [R in RpcGroup.Rpcs<Group> as R["_tag"]]: (
    ...args: ParametersOf<Rpc.Payload<R>>
  ) => Answer<Rpc.Success<R>>;
};
export type Operations<Group> = {
  [K in keyof Calls<Group> as K extends `${string}:${infer Name}` ? Name : never]: Calls<Group>[K];
};

import type { CoreRequester } from "../client/requester.js";
import type { FourDKey } from "../types.js";

function unwrapFunctionResult<R>(body: unknown): R {
  if (body && typeof body === "object" && !Array.isArray(body) && "result" in body) {
    return (body as Record<string, unknown>).result as R;
  }
  return body as R;
}

/** Function invocation at all 4D scopes. Paths are never guessed from metadata. */
export class FunctionInvoker {
  constructor(private readonly requester: CoreRequester) {}

  assertAllowed(name: string): void {
    this.requester.assertFunctionAllowed(name);
  }

  private async invoke<R>(url: string, operation: string, args: readonly unknown[]): Promise<R> {
    const name = operation.split(".").pop() ?? operation;
    this.assertAllowed(name);
    const response = await this.requester.request<unknown>("POST", url, {
      body: [...args],
      operation,
    });
    return unwrapFunctionResult<R>(response.data);
  }

  datastore<R = unknown>(functionName: string, args: readonly unknown[] = []): Promise<R> {
    return this.invoke<R>(
      this.requester.uri.catalogFunction(functionName),
      `function:datastore.${functionName}`,
      args,
    );
  }

  dataClass<R = unknown>(dataClass: string, functionName: string, args: readonly unknown[] = []): Promise<R> {
    return this.invoke<R>(
      this.requester.uri.dataClassFunction(dataClass, functionName),
      `function:${dataClass}.${functionName}`,
      args,
    );
  }

  entity<R = unknown>(dataClass: string, key: FourDKey, functionName: string, args: readonly unknown[] = []): Promise<R> {
    return this.invoke<R>(
      this.requester.uri.entityFunction(dataClass, key, functionName),
      `function:${dataClass}:${key}.${functionName}`,
      args,
    );
  }

  selection<R = unknown>(
    dataClass: string,
    entitySetId: string,
    functionName: string,
    args: readonly unknown[] = [],
  ): Promise<R> {
    const key = entitySetId.includes("$entityset/")
      ? entitySetId.slice(entitySetId.indexOf("$entityset/") + "$entityset/".length)
      : entitySetId;
    return this.invoke<R>(
      this.requester.uri.entitySetFunction(dataClass, key, functionName),
      `function:${dataClass}:selection.${functionName}`,
      args,
    );
  }

  singleton<R = unknown>(singletonName: string, functionName: string, args: readonly unknown[] = []): Promise<R> {
    return this.invoke<R>(
      this.requester.uri.singletonFunction(singletonName, functionName),
      `function:singleton:${singletonName}.${functionName}`,
      args,
    );
  }
}

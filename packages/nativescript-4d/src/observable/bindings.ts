import { Observable } from "@nativescript/core/data/observable";
import { ObservableArray } from "@nativescript/core/data/observable-array";
import type { Entity, Selection } from "@miyako/4d-core";

export interface BindableEntity<T extends object> extends Observable {
  /** The underlying protocol entity; mutations through it remain authoritative. */
  readonly entity: Entity<T>;
  /** Notify bindings after refresh/reload/reconnect replaced server values. */
  refresh(): void;
  dispose(): void;
}

/**
 * Two-way NativeScript Observable binding for an entity. Writes mark the
 * entity dirty so a later save sends only the changed attributes.
 */
export function bindable<T extends object>(entity: Entity<T>): BindableEntity<T> {
  const observable = new Observable() as BindableEntity<T>;
  const names = Object.keys(entity.toJSON() as Record<string, unknown>);
  const notify = (name: string): void => {
    observable.notify({
      eventName: Observable.propertyChangeEvent,
      object: observable,
      propertyName: name,
      value: (entity as unknown as Record<string, unknown>)[name],
    });
  };
  Object.defineProperty(observable, "entity", {
    enumerable: false,
    configurable: true,
    get: () => entity,
  });
  for (const name of names) {
    // Never shadow Observable methods such as get/set/on.
    if (name in observable) continue;
    Object.defineProperty(observable, name, {
      enumerable: true,
      configurable: true,
      get: () => (entity as unknown as Record<string, unknown>)[name],
      set: (value: unknown) => {
        (entity as unknown as Record<string, unknown>)[name] = value;
        notify(name);
      },
    });
  }
  Object.defineProperty(observable, "refresh", {
    enumerable: false,
    configurable: true,
    value: () => {
      for (const name of names) notify(name);
    },
  });
  Object.defineProperty(observable, "dispose", {
    enumerable: false,
    configurable: true,
    value: () => {
      observable.removeEventListener(Observable.propertyChangeEvent);
    },
  });
  return observable;
}

/**
 * ObservableArray containing the protocol entities. Bind each item with
 * `bindable()` when the UI needs two-way attribute binding.
 */
export function bindableSelection<T extends object>(selection: Selection<T>): ObservableArray<Entity<T>> {
  return new ObservableArray<Entity<T>>([...selection.entities]);
}

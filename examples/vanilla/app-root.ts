import {
  Application,
  Button,
  Label,
  ListView,
  Page,
  StackLayout,
  TextField,
} from "@nativescript/core";
import { FourD, isFourDError } from "nativescript-4d";
import { createOffline, type SqliteDriver } from "@miyako/4d-offline";

// Replace with a real driver for the SQLite package used by the app.
declare function createYourNativeSqliteDriver(name: string): SqliteDriver;

interface Customer {
  __KEY: string;
  name: string;
  active?: boolean;
}

const page = new Page();
const layout = new StackLayout();
layout.className = "p-4";

const status = new Label();
const username = new TextField();
username.hint = "4D username";
const password = new TextField();
password.hint = "4D password";
password.secure = true;
const login = new Button();
login.text = "Login";
const list = new ListView();
const editor = new TextField();
editor.hint = "Selected customer name";
const save = new Button();
save.text = "Save offline";
const message = new Label();
message.textWrapping = true;

layout.addChild(status);
layout.addChild(username);
layout.addChild(password);
layout.addChild(login);
layout.addChild(list);
layout.addChild(editor);
layout.addChild(save);
layout.addChild(message);
page.content = layout;

let client: Awaited<ReturnType<typeof FourD.connect>> | undefined;
let offline: ReturnType<typeof createOffline> | undefined;
let selected: Customer | undefined;

function describe(error: unknown): string {
  return isFourDError(error) ? `${error.kind}: ${error.message}` : String(error);
}

async function refresh(): Promise<void> {
  if (!client || !offline) return;
  const customers = client.dataClass<Customer>("Customer");
  const result = await offline.cache.list(customers, { orderBy: "name", top: 50 }, { policy: "staleWhileRevalidate" });
  list.items = result.entities.map((entity) => ({ name: String(entity.name ?? ""), key: entity.key }));
  status.text = `${result.count} customers (${result.source}${result.stale ? ", stale" : ""})`;
}

async function replay(): Promise<void> {
  if (!client || !offline) return;
  const dataClasses = { Customer: client.dataClass<Customer>("Customer") };
  const result = await offline.outbox.replay({ dataClasses });
  const conflicts = await offline.outbox.conflicts("Customer");
  if (conflicts.length > 0) {
    // Real apps should present local/base/server values before choosing.
    await offline.outbox.resolveConflict(conflicts[0]!.id, "clientWins", { dataClasses });
  }
  message.text = `Replayed ${result.completed} write(s); conflicts: ${result.conflicts}`;
  await refresh();
}

async function loginAndOpen(): Promise<void> {
  try {
    client = await FourD.connect({
      baseUrl: "https://erp.example.com",
      auth: { mode: "forceLogin", functionName: "authentify" },
      useSecureStorage: true,
      secureNamespace: "com.example.erp",
      functionAllowlist: ["authentify"],
    });
    await client.auth.login({ name: username.text, password: password.text });
    password.text = "";
    offline = createOffline({
      driver: createYourNativeSqliteDriver("customer.sqlite"),
      serverId: "erp",
      userId: client.auth.userId ?? username.text,
      cache: { list: "staleWhileRevalidate", detail: "networkFirst" },
    });
    await offline.initialize();
    await client.catalog.load();
    await refresh();

    // Replay queued edits when connectivity returns or the app foregrounds.
    FourD.attach(client, {
      restoreSession: false,
      syncOnForeground: true,
      observeConnectivity: true,
      sync: async () => {
        try {
          await replay();
        } catch (error) {
          message.text = describe(error);
        }
      },
    }).start();
  } catch (error) {
    message.text = describe(error);
  }
}

login.on("tap", () => void loginAndOpen());

list.on("itemTap", async (args) => {
  if (!client || !offline) return;
  const tapped = (args.view as ListView).items?.[args.index] as { key: string } | undefined;
  if (!tapped) return;
  try {
    const customers = client.dataClass<Customer>("Customer");
    const cached = await offline.cache.get(customers, tapped.key, { policy: "networkFirst" });
    selected = cached.entity as unknown as Customer;
    editor.text = selected.name;
    message.text = `Loaded ${selected.__KEY} (${cached.source})`;
  } catch (error) {
    message.text = describe(error);
  }
});

save.on("tap", async () => {
  if (!client || !offline || !selected) return;
  try {
    await offline.outbox.enqueueUpdate(client.dataClass<Customer>("Customer"), selected.__KEY, { name: editor.text });
    message.text = "Saved locally. It will replay when online.";
  } catch (error) {
    message.text = describe(error);
  }
});

Application.on(Application.launchEvent, () => {
  page.actionBarHidden = true;
  page.content = layout;
});

export default page;

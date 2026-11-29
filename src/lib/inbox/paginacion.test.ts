import { describe, expect, it } from "vitest";
import { makeTestDb } from "@/lib/db/test-db";
import { conversations, messages, organization } from "@/lib/db/schema";
import { getThread, listConversationsPage } from "./store";
import { mezclarPrimeraPagina } from "./paginacion";

async function sembrar(db: ReturnType<typeof makeTestDb>["db"], chats: number, mismoMomento = false) {
  await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
  const base = Date.now();
  for (let i = 0; i < chats; i++) {
    const t = new Date(mismoMomento ? base : base - i * 1000);
    await db.insert(conversations).values({
      id: `c${String(i).padStart(3, "0")}`, orgId: "o1", phone: `+57300${i}`, status: "open",
      unreadCount: 0, lastMessageAt: t, createdAt: t,
    });
  }
}

describe("bandeja paginada", () => {
  it("trae de a una página y sigue con el cursor sin repetir ni saltarse chats", async () => {
    const { db } = makeTestDb();
    await sembrar(db, 120);
    const p1 = await listConversationsPage(db, "o1", { limit: 50 });
    expect(p1.items).toHaveLength(50);
    expect(p1.items[0].id).toBe("c000");
    expect(p1.nextCursor).not.toBeNull();
    const p2 = await listConversationsPage(db, "o1", { limit: 50, cursor: p1.nextCursor! });
    const p3 = await listConversationsPage(db, "o1", { limit: 50, cursor: p2.nextCursor! });
    expect(p3.items).toHaveLength(20);
    expect(p3.nextCursor).toBeNull();
    const ids = [...p1.items, ...p2.items, ...p3.items].map((c) => c.id);
    expect(new Set(ids).size).toBe(120);
  });

  it("con chats a la misma hora el cursor desempata por id", async () => {
    const { db } = makeTestDb();
    await sembrar(db, 30, true);
    const p1 = await listConversationsPage(db, "o1", { limit: 10 });
    const p2 = await listConversationsPage(db, "o1", { limit: 10, cursor: p1.nextCursor! });
    const p3 = await listConversationsPage(db, "o1", { limit: 10, cursor: p2.nextCursor! });
    const ids = [...p1.items, ...p2.items, ...p3.items].map((c) => c.id);
    expect(new Set(ids).size).toBe(30);
  });

  it("el refresco pone arriba la primera página nueva y conserva lo que ya se había bajado", () => {
    const viejo = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
    const nueva = [{ id: "c", x: 1 }, { id: "z" }, { id: "a" }];
    expect(mezclarPrimeraPagina(viejo, nueva).map((c) => c.id)).toEqual(["c", "z", "a", "b", "d"]);
  });
});

describe("chat con muchos mensajes", () => {
  it("abre solo los últimos N mensajes y avisa que hay anteriores", async () => {
    const { db } = makeTestDb();
    await sembrar(db, 1);
    const t0 = Date.now() - 1_000_000;
    for (let j = 0; j < 30; j++) {
      await db.insert(messages).values({
        id: `m${j}`, conversationId: "c000", orgId: "o1", direction: j % 2 ? "out" : "in",
        wamid: `w${j}`, type: "text", body: `msg ${j}`, createdAt: new Date(t0 + j * 1000),
      });
    }
    const t = await getThread(db, "o1", "c000", { limite: 10 });
    expect(t?.messages.map((m) => m.body)).toEqual(Array.from({ length: 10 }, (_, k) => `msg ${20 + k}`));
    expect(t?.hayAnteriores).toBe(true);
    const todo = await getThread(db, "o1", "c000", { limite: 100 });
    expect(todo?.messages).toHaveLength(30);
    expect(todo?.hayAnteriores).toBe(false);
  });
});

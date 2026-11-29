// Mide la bandeja con muchos chats: bun x tsx scripts/bench/inbox.bench.ts
// CONVS=3000 MSGS=20 LARGO=5000 (mensajes del chat más largo)
import { makeTestDb } from "@/lib/db/test-db";
import { listConversations, listConversationsPage, getThread } from "@/lib/inbox/store";
import { MENSAJES_POR_CHAT } from "@/lib/inbox/paginacion";
import { labelsByConversation } from "@/lib/inbox/labels";

const CONVS = Number(process.env.CONVS ?? 3000);
const MSGS = Number(process.env.MSGS ?? 20);
const LARGO = Number(process.env.LARGO ?? 5000);

function medir<T>(nombre: string, fn: () => Promise<T>) {
  return (async () => {
    const t = performance.now();
    const r = await fn();
    const ms = performance.now() - t;
    const kb = Math.round(JSON.stringify(r).length / 1024);
    console.log(`${nombre.padEnd(34)} ${ms.toFixed(0).padStart(6)} ms  ${String(kb).padStart(6)} KB`);
    return r;
  })();
}

async function main() {
  const { sqlite, db } = makeTestDb();
  const ahora = Math.floor(Date.now() / 1000);
  sqlite.prepare("insert into organization (id,name,slug,created_at) values ('o1','o1','o1',?)").run(ahora);
  const insC = sqlite.prepare("insert into contacts (id,org_id,phone,name,created_at,updated_at) values (?,?,?,?,?,?)");
  const insV = sqlite.prepare("insert into conversations (id,org_id,phone,contact_id,last_message_at,last_incoming_at,unread_count,status,agent_paused,created_at) values (?,?,?,?,?,?,?,?,0,?)");
  const insM = sqlite.prepare("insert into messages (id,conversation_id,org_id,direction,wamid,type,body,created_at) values (?,?,?,?,?,?,?,?)");
  sqlite.transaction(() => {
    for (let i = 0; i < CONVS; i++) {
      const t = ahora - i * 20;
      const tel = `+57300${String(i).padStart(7, "0")}`;
      insC.run(`k${i}`, "o1", tel, `Cliente ${i}`, t, t);
      insV.run(`c${i}`, "o1", tel, `k${i}`, t, t, i % 3, "open", t);
      const n = i === 0 ? LARGO : MSGS;
      for (let j = 0; j < n; j++) {
        insM.run(`m${i}_${j}`, `c${i}`, "o1", j % 2 ? "out" : "in", `w${i}_${j}`, "text", `Mensaje ${j} del chat ${i}, con algo de texto para que pese como uno real`, t - (n - j));
      }
    }
  })();
  console.log(`Base: ${CONVS} chats, ${CONVS * MSGS + LARGO} mensajes\n`);
  const convs = await medir("lista de chats (bandeja)", () => listConversations(db, "o1"));
  await medir("etiquetas de esos chats", () => labelsByConversation(db, "o1", convs.map((c) => c.id)));
  await medir("buscar 'cliente 12'", () => listConversations(db, "o1", { q: "cliente 12" }));
  await medir(`abrir chat largo (${LARGO} msgs)`, () => getThread(db, "o1", "c0"));
  await medir(`abrir chat normal (${MSGS} msgs)`, () => getThread(db, "o1", "c5"));
  console.log("\n— Con el arreglo —");
  const p1 = await medir("bandeja: primera página (50)", () => listConversationsPage(db, "o1"));
  await medir("bandeja: página siguiente", () => listConversationsPage(db, "o1", { cursor: p1.nextCursor }));
  await medir(`abrir chat largo (últimos ${MENSAJES_POR_CHAT})`, () => getThread(db, "o1", "c0", { limite: MENSAJES_POR_CHAT }));
  console.log(`\nfilas: lista completa ${convs.length}, página ${p1.items.length}`);
}
main();

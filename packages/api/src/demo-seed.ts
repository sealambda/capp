import {
  type Actor,
  createBookkeepingService,
  createBooksService,
  createCoursesService,
  createDirectoryService,
  createFleetService,
  createMembershipRequestsService,
  createMembershipService,
  createTenantStorage,
  type EmailPort,
  parseOrgProfile,
  type StaffAccessPort,
  type StoragePort,
  submitMembershipRequest,
} from "@capp/core";
import { createTenantDb, type Db, newId } from "@capp/db";
import { seedDemoInvitation, seedDemoOrgShell } from "@capp/db/seed";
import { summarizeOperation } from "@capp/i18n/bookkeeping";
import { medicalCertReviewedEmail } from "@capp/i18n/emails";
import { buildRequestEmails } from "./routers/services.ts";

/** Organization and logins seeded by `pnpm db:seed:demo` (locally, `password123` for every user). */
export const DEMO_ORG = {
  id: "org_vela_demo",
  name: "Vela Demo ASD",
  slug: "vela-demo",
  password: "password123",
  metadata: JSON.stringify({
    bookkeeping: {
      legalName: "Vela Demo Associazione Sportiva Dilettantistica",
      legalAddress: "Via del Porto 1, 22100 Como (CO)",
      taxCode: "95012340139",
      vatNumber: "03456780131",
      bankTransfer: {
        iban: "IT60X0542811101000000123456",
        accountHolder: "Vela Demo ASD",
        bankName: "Intesa Sanpaolo",
      },
    },
  }),
  users: [
    { id: "usr_alice", name: "Alice", email: "alice@example.com" },
    { id: "usr_sara", name: "Sara", email: "sara@example.com" },
    { id: "usr_ivo", name: "Ivo", email: "ivo@example.com" },
    { id: "usr_chiara", name: "Chiara Conti", email: "chiara@example.com", locale: "it" },
    { id: "usr_lorenzo", name: "Lorenzo Bianchi", email: "lorenzo@example.com", locale: "it" },
    { id: "usr_paola", name: "Paola Verdi", email: "paola.verdi@example.com", locale: "it" },
  ],
  members: [
    { id: "mem_demo_alice", organizationId: "org_vela_demo", userId: "usr_alice", role: "owner" },
    { id: "mem_demo_sara", organizationId: "org_vela_demo", userId: "usr_sara", role: "admin" },
    { id: "mem_demo_ivo", organizationId: "org_vela_demo", userId: "usr_ivo", role: "instructor" },
    { id: "mem_demo_chiara", organizationId: "org_vela_demo", userId: "usr_chiara", role: "instructor" },
    { id: "mem_demo_lorenzo", organizationId: "org_vela_demo", userId: "usr_lorenzo", role: "member" },
    { id: "mem_demo_paola", organizationId: "org_vela_demo", userId: "usr_paola", role: "member" },
  ],
} as const;

const SCUOLA = "RIMBORSO-USCITA-2026-SCUOLA";
const CROCIERA = "RIMBORSO-USCITA-2026-CROCIERA";

const noopEmail: EmailPort = { send: async () => ({ messageId: "demo-noop" }) };
const noopWaitUntil = (promise: Promise<unknown>) => {
  void promise.catch(() => {});
};
const pdfBase64 = (label: string) => {
  const safe = label.replace(/[^\x20-\x7e]/g, "");
  return btoa(`%PDF-1.4\n% ${safe}\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n`);
};
const pdfFile = (fileName: string, label = fileName) => ({
  fileName,
  mimeType: "application/pdf" as const,
  base64Data: pdfBase64(label),
});

function createCounter() {
  let seq = 0;
  return () => `demo_${++seq}`;
}

function makeActor(userId: string, role: Actor["role"], channel: Actor["channel"] = "ui"): Actor {
  return { userId, organizationId: DEMO_ORG.id, role, scopes: ["*"], channel };
}

function createHarness(db: Db, storage: StoragePort) {
  const tenantDb = createTenantDb(db, DEMO_ORG.id);
  const tenantStorage = createTenantStorage(storage, DEMO_ORG.id);
  const profile = { getProfile: async () => parseOrgProfile(await tenantDb.organization()) };
  const emails = buildRequestEmails("it");
  const nextKey = createCounter();

  const staffFor = (inviterId: string): StaffAccessPort => ({
    invite: async ({ email, role }) => {
      const id = newId("inv");
      await seedDemoInvitation(db, {
        id,
        organizationId: DEMO_ORG.id,
        email,
        role,
        inviterId,
        expiresAt: new Date(Date.now() + 7 * 86_400_000),
      });
      return id;
    },
    cancelInvitation: async () => {},
    updateMemberRole: async () => {},
    removeMember: async () => {},
  });

  const at = (isoDate: string, actor: Actor = makeActor("usr_alice", "owner")) => {
    const now = () => Date.parse(`${isoDate}T10:00:00Z`);
    const bookkeeping = createBookkeepingService({
      actor,
      repo: tenantDb.bookkeeping,
      directory: tenantDb.directory,
      fleet: tenantDb.fleet,
      courses: tenantDb.courses,
      profile,
      cardTypes: tenantDb.membership,
      newId,
      now,
    });
    const directory = createDirectoryService({
      actor,
      directory: tenantDb.directory,
      repo: tenantDb.bookkeeping,
      courses: tenantDb.courses,
      staff: staffFor(actor.userId),
      crm: tenantDb.crm,
      profile,
    });
    const courses = createCoursesService({
      actor,
      courses: tenantDb.courses,
      bookkeeping: tenantDb.bookkeeping,
      submit: bookkeeping.submit,
      profile,
      newId,
    });
    const fleet = createFleetService({ actor, fleet: tenantDb.fleet });
    const membership = createMembershipService({
      actor,
      repo: tenantDb.membership,
      directory: tenantDb.directory,
      storage: tenantStorage,
      profile,
      email: noopEmail,
      waitUntil: noopWaitUntil,
      appUrl: "http://localhost:3000",
      orgSlug: DEMO_ORG.slug,
      emails: { medicalCertReviewed: ({ to: _, ...input }) => medicalCertReviewedEmail(input, { locale: "it" }) },
      newId,
      now,
    });
    const requests = createMembershipRequestsService({
      actor,
      membership: tenantDb.membership,
      directory: tenantDb.directory,
      bookkeeping: tenantDb.bookkeeping,
      fleet: tenantDb.fleet,
      courses: tenantDb.courses,
      storage: tenantStorage,
      profile,
      staff: staffFor(actor.userId),
      crm: tenantDb.crm,
      email: noopEmail,
      waitUntil: noopWaitUntil,
      appUrl: "http://localhost:3000",
      orgSlug: DEMO_ORG.slug,
      emails,
      newId,
      now,
    });
    const books = createBooksService({
      actor,
      repo: tenantDb.bookkeeping,
      directory: tenantDb.directory,
      fleet: tenantDb.fleet,
      courses: tenantDb.courses,
      profile,
      reports: bookkeeping,
      describe: (summary) => summarizeOperation(summary, { locale: "it" }),
      now,
    });
    return { bookkeeping, directory, courses, fleet, membership, requests, books, now };
  };

  const post = async (
    date: string,
    recipeId: string,
    input: Record<string, unknown>,
    actor: Actor = makeActor("usr_alice", "owner"),
  ) => at(date, actor).bookkeeping.submit({ recipeId, idempotencyKey: nextKey(), input });

  const openItems = async (partyId: string, direction?: "receivable" | "payable") =>
    at("2026-12-01").bookkeeping.listOpenItems({ partyId, direction });

  const findOpen = async (
    partyId: string,
    match: string | ((desc: string) => boolean),
    direction?: "receivable" | "payable",
  ) => {
    const items = await openItems(partyId, direction);
    const pred = typeof match === "string" ? (d: string) => d.includes(match) : match;
    const found = items.find((i) => pred(i.description));
    if (!found) {
      throw new Error(
        `Open item not found for ${partyId} matching ${String(match)} (have: ${items.map((i) => i.description).join(" | ")})`,
      );
    }
    return found;
  };

  const issueCard = async (
    partyId: string,
    seasonYear: number,
    cardType: string,
    cardNumber: string,
    issuedDate: string,
  ) => {
    const cards = await tenantDb.directory.listMemberships(partyId);
    const card = cards.find((c) => c.seasonYear === seasonYear && c.cardType === cardType && c.status === "active");
    if (card && card.federationStatus === "to_issue") {
      await at(issuedDate, makeActor("usr_sara", "admin")).membership.markCardIssued({
        membershipId: card.id,
        externalCardNumber: cardNumber,
      });
    }
  };

  const submitJoin = (date: string, payload: Parameters<typeof submitMembershipRequest>[0]["payload"]) =>
    submitMembershipRequest({
      membership: tenantDb.membership,
      storage: tenantStorage,
      profile,
      email: noopEmail,
      waitUntil: noopWaitUntil,
      appUrl: "http://localhost:3000",
      orgSlug: DEMO_ORG.slug,
      emails,
      newId,
      payload,
      idempotencyKey: nextKey(),
      now: () => Date.parse(`${date}T10:00:00Z`),
    });

  const addCert = async (
    partyId: string,
    issuedOn: string,
    fileName: string,
    kind: "non_agonistico" | "agonistico",
    review?: { decision: "approved" | "rejected"; on: string; reason?: string },
  ) => {
    const cert = await at(review?.on ?? issuedOn).membership.uploadMedicalCertificate({
      partyId,
      kind,
      issuedOn,
      file: pdfFile(fileName, `${partyId} ${issuedOn}`),
    });
    if (review) {
      await at(review.on, makeActor("usr_sara", "admin")).membership.reviewMedicalCertificate({
        certId: cert.id,
        decision: review.decision,
        ...(review.reason ? { rejectionReason: review.reason } : {}),
      });
    }
    return cert;
  };

  const settleAll = async (
    partyId: string,
    date: string,
    method: "bank_transfer" | "cash" | "pos_card",
    fee?: number,
  ) => {
    const items = await openItems(partyId, "receivable");
    if (items.length === 0) return null;
    // Never mix institutional (1200) and commercial (1210) open items in one receipt/payment.
    const groups = new Map<string, typeof items>();
    for (const item of items) {
      groups.set(item.controlAccountCode, [...(groups.get(item.controlAccountCode) ?? []), item]);
    }
    let last: Awaited<ReturnType<typeof post>> | null = null;
    for (const [index, groupItems] of [...groups.values()].entries()) {
      const total = groupItems.reduce((sum, item) => sum + item.openCents, 0);
      if (total <= 0) continue;
      last = await post(date, "member_payment", {
        party: partyId,
        date,
        amountCents: total,
        method,
        ...(fee && index === 0 ? { providerFeeCents: fee } : {}),
        allocations: groupItems.map((i) => ({ openItemId: i.id, amountCents: i.openCents })),
      });
    }
    return last;
  };

  const settleInstructor = async (
    instructorId: string,
    date: string,
    method: "bank_transfer" | "cash" | undefined,
    netAr = true,
  ) => {
    const payables = await openItems(instructorId, "payable");
    const apTotal = payables.reduce((sum, i) => sum + i.openCents, 0);
    if (apTotal <= 0) return null;
    const arItems = netAr
      ? (await openItems(instructorId, "receivable")).filter((i) => i.controlAccountCode === "1200")
      : [];
    const arTotal = arItems.reduce((sum, i) => sum + i.openCents, 0);
    const needsMethod = apTotal !== arTotal;
    return post(date, "instructor_payment", {
      instructor: instructorId,
      date,
      apAllocations: payables.map((i) => ({ openItemId: i.id, amountCents: i.openCents })),
      ...(arItems.length > 0
        ? { arNettingAllocations: arItems.map((i) => ({ openItemId: i.id, amountCents: i.openCents })) }
        : {}),
      ...(needsMethod && method ? { method } : {}),
    });
  };

  return {
    tenantDb,
    tenantStorage,
    at,
    post,
    openItems,
    findOpen,
    issueCard,
    submitJoin,
    addCert,
    settleAll,
    settleInstructor,
    nextKey,
  };
}

type Harness = ReturnType<typeof createHarness>;

const COURSE_SPECS = [
  { code: "PAT-2024-01", name: "Patente nautica gennaio 2024", startDate: "2024-01-20", tpl: "PATENTE" },
  { code: "VELA-BASE-2024-05", name: "Corso vela base maggio 2024", startDate: "2024-05-11", tpl: "VELA-BASE" },
  {
    code: "VELA-PERF-2024-09",
    name: "Corso vela perfezionamento settembre 2024",
    startDate: "2024-09-21",
    tpl: "VELA-PERF",
  },
  { code: "PAT-2025-02", name: "Patente nautica febbraio 2025", startDate: "2025-02-01", tpl: "PATENTE" },
  {
    code: "VELA-AVANZATO-2025-03",
    name: "Corso vela avanzato marzo 2025",
    startDate: "2025-03-15",
    tpl: "VELA-AVANZATO",
  },
  { code: "VELA-SPIN-2025-06", name: "Corso spinnaker giugno 2025", startDate: "2025-06-14", tpl: "VELA-SPINNAKER" },
  { code: "VELA-BASE-2026-04", name: "Corso vela base aprile 2026", startDate: "2026-04-11", tpl: "VELA-BASE" },
  {
    code: "VELA-AVANZATO-2026-09",
    name: "Corso vela avanzato settembre 2026",
    startDate: "2026-09-12",
    tpl: "VELA-AVANZATO",
  },
] as const;

const MEMBER_SPECS = [
  {
    key: "lorenzo",
    name: "Lorenzo Bianchi",
    email: "lorenzo@example.com",
    birthDate: "1991-03-12",
    taxCode: "BNCLNZ91C12C933A",
    fiv: true,
    seasons: [2024, 2025, 2026],
  },
  {
    key: "giulia",
    name: "Giulia Moretti",
    email: "giulia.moretti@example.com",
    birthDate: "1994-08-08",
    taxCode: "MRTGLI94M48F205K",
    fiv: true,
    seasons: [2024, 2025, 2026, 2027],
  },
  {
    key: "davide",
    name: "Davide Colombo",
    email: "davide.colombo@example.com",
    birthDate: "1988-04-03",
    taxCode: "CLMDVD88D03C933M",
    fiv: false,
    seasons: [2024, 2025, 2026],
  },
  {
    key: "federica",
    name: "Federica Galli",
    email: "federica.galli@example.com",
    birthDate: "1992-05-15",
    taxCode: "GLLFRC92E55C933R",
    fiv: false,
    seasons: [2024, 2025, 2026],
  },
  {
    key: "nicola",
    name: "Nicola Ferretti",
    email: "nicola.ferretti@example.com",
    birthDate: "1985-02-14",
    taxCode: "FRRNCL85B14C933V",
    fiv: true,
    seasons: [2024, 2025, 2026],
  },
  {
    key: "sofia",
    name: "Sofia Pellegrini",
    email: "sofia.pellegrini@example.com",
    birthDate: "1997-07-20",
    taxCode: "PLLSFO97L60F205W",
    fiv: false,
    seasons: [2024, 2025, 2026],
  },
  {
    key: "alessandro",
    name: "Alessandro Villa",
    email: "alessandro.villa@example.com",
    birthDate: "1983-06-22",
    taxCode: "VLLLSN83H22C933Q",
    fiv: true,
    seasons: [2024, 2025, 2026],
  },
  {
    key: "beatrice",
    name: "Beatrice Cattaneo",
    email: "beatrice.cattaneo@example.com",
    birthDate: "1996-10-04",
    taxCode: "CTTBRC96R44C933S",
    fiv: false,
    seasons: [2024, 2025, 2026],
  },
  {
    key: "tommaso",
    name: "Tommaso Riva",
    email: "tommaso.riva@example.com",
    birthDate: "1990-01-10",
    taxCode: "RVITMS90A10C933P",
    fiv: false,
    seasons: [2024, 2025, 2026],
  },
  {
    key: "valentina",
    name: "Valentina Sala",
    email: "valentina.sala@example.com",
    birthDate: "1993-09-12",
    taxCode: "SLAVNT93P52C933H",
    fiv: true,
    seasons: [2025, 2026],
  },
  {
    key: "filippo",
    name: "Filippo Marchetti",
    email: "filippo.marchetti@example.com",
    birthDate: "1987-11-18",
    taxCode: "MRCFPP87S18C933E",
    fiv: false,
    seasons: [2025, 2026],
  },
  {
    key: "camilla",
    name: "Camilla Brambilla",
    email: "camilla.brambilla@example.com",
    birthDate: "1999-12-21",
    taxCode: "BRMCLL99T61F205Z",
    fiv: false,
    seasons: [2025, 2026],
  },
  {
    key: "gabriele",
    name: "Gabriele Lombardo",
    email: "gabriele.lombardo@example.com",
    birthDate: "1986-05-05",
    taxCode: "LMBGRL86E05C933Y",
    fiv: false,
    seasons: [2024, 2025],
  },
  {
    key: "michela",
    name: "Michela Pozzi",
    email: "michela.pozzi@example.com",
    birthDate: "1995-01-02",
    taxCode: "PZZMHL95A42C933B",
    fiv: false,
    seasons: [2024, 2025, 2026],
  },
  {
    key: "riccardo",
    name: "Riccardo Fontana",
    email: "riccardo.fontana@example.com",
    birthDate: "1989-06-15",
    taxCode: "FNTRCR89G15C933T",
    fiv: true,
    seasons: [2025, 2026],
  },
  {
    key: "anna",
    name: "Anna Monti",
    email: "anna.monti@example.com",
    birthDate: "1998-03-07",
    taxCode: "MNTNNA98C47C933D",
    fiv: false,
    seasons: [2026],
  },
  {
    key: "simone",
    name: "Simone De Luca",
    email: "simone.deluca@example.com",
    birthDate: "1992-08-28",
    taxCode: "DLCSMN92M28C933N",
    fiv: false,
    seasons: [2026],
  },
  {
    key: "martina",
    name: "Martina Grassi",
    email: "martina.grassi@example.com",
    birthDate: "2000-04-25",
    taxCode: "GRSMTN00D65C933G",
    fiv: false,
    seasons: [2026],
  },
  {
    key: "luca",
    name: "Luca Verdi",
    email: "paola.verdi@example.com",
    birthDate: "2015-01-01",
    taxCode: "VRDLCU15A01H501Z",
    fiv: true,
    seasons: [2025, 2026],
  },
] as const;

const SUPPLIERS = [
  { key: "cantiere", name: "Cantiere Nautico Lario", vatNumber: "IT02134560132" },
  { key: "veleria", name: "Veleria Como S.r.l.", vatNumber: "IT03123450138" },
  { key: "assicurazioni", name: "Assicurazioni Nautiche Lariane", vatNumber: "IT04198760134" },
] as const;

const CUSTOMERS = [
  { key: "lariotech", name: "Lario Tech S.r.l.", vatNumber: "IT05234560137" },
  { key: "rivastudio", name: "Studio Architettura Riva", vatNumber: "IT06345670139" },
] as const;

async function seedChiaraLifecycle(
  h: Harness,
  ids: {
    boats: Record<string, string>;
    courses: Record<string, string>;
    instructors: Record<string, string>;
    members: Record<string, string>;
  },
) {
  const ivo = ids.instructors.ivo ?? "";
  const matteo = ids.instructors.matteo ?? "";
  const b1 = ids.boats.B1 ?? "";
  const b2 = ids.boats.B2 ?? "";
  const b3 = ids.boats.B3 ?? "";
  const b4 = ids.boats.B4 ?? "";
  const b5 = ids.boats.B5 ?? "";
  const pat2024 = ids.courses["PAT-2024-01"] ?? "";
  const perf2024 = ids.courses["VELA-PERF-2024-09"] ?? "";
  const avz2025 = ids.courses["VELA-AVANZATO-2025-03"] ?? "";
  const giulia = ids.members.giulia ?? "";
  const davide = ids.members.davide ?? "";
  const federica = ids.members.federica ?? "";
  const sofia = ids.members.sofia ?? "";

  // 1. 2024-01-15: Join request without medical cert yet, attracted by Patente nautica.
  const join = await h.submitJoin("2024-01-15", {
    firstName: "Chiara",
    lastName: "Conti",
    birthDate: "1993-07-18",
    birthPlace: "Como",
    birthProvince: "CO",
    taxCode: "CNTCHR93L58C933F",
    address: "Via Volta 24",
    postalCode: "22100",
    city: "Como",
    province: "CO",
    country: "IT",
    phone: "+39 333 4567890",
    email: "chiara@example.com",
    guardianName: null,
    initiative: "Patente nautica",
    statuteAccepted: true,
    consents: { photo_video: true },
    privacyNoticeVersion: "2026-12",
    seasonYear: 2024,
    cards: ["CLUB", "UISP"],
    paymentMethodHint: "bank_transfer",
  });

  // 2. 2024-01-16: Secretary approves request -> €50 pending_payment; link login; add unbilled to Patente.
  const approved = await h.at("2024-01-16", makeActor("usr_sara", "admin")).requests.approveRequest({
    requestId: join.requestId,
    approveMedicalCert: false,
  });
  const chiara = approved.partyId;
  await h.tenantDb.directory.setPartyUser(chiara, "usr_chiara");
  await h.at("2024-01-16", makeActor("usr_sara", "admin")).courses.addParticipant(pat2024, {
    partyId: chiara,
    variant: null,
    priceCents: null,
  });

  // 3. 2024-01-20: Bank transfer €500 -> €50 activates Club + UISP, €450 remains as unallocated credit.
  await h.post("2024-01-20", "member_payment", {
    party: chiara,
    date: "2024-01-20",
    amountCents: 50_000,
    method: "bank_transfer",
    externalRef: "BON-2024-CHIARA-01",
  });
  await h.issueCard(chiara, 2024, "UISP", "UISP-2024-00412", "2024-01-22");

  // 4. 2024-02-02: Medical certificate provided later and approved.
  await h.addCert(chiara, "2024-02-01", "chiara-med-2024.pdf", "non_agonistico", {
    decision: "approved",
    on: "2024-02-02",
  });

  // 5. 4 included Patente outings (3–4 students = €50 each -> €200 total).
  const patOutingDates = ["2024-02-17", "2024-02-24", "2024-03-02", "2024-03-09"] as const;
  for (const [idx, date] of patOutingDates.entries()) {
    await h.post(date, "outing", {
      date,
      boat: idx % 2 === 0 ? b1 : b2,
      instructor: ivo,
      reimbursement: SCUOLA,
      participants: [
        { party: chiara, paidCash: false },
        { party: giulia, paidCash: true },
        { party: davide, paidCash: true },
        ...(idx % 2 === 0 ? [{ party: federica, paidCash: true }] : []),
      ],
      notes: `Uscita corso patente #${idx + 1}`,
    });
  }

  // 6. 2024-03-15: Decides on Patente Oltre (€1,350) with first-class €200 included outings credit,
  //    applies €450 initial advance FIRST, then €200 credit note to the 4 outings.
  await h.post("2024-03-15", "course_enrollment", {
    member: chiara,
    course: pat2024,
    variant: "oltre_motore_vela",
    price: "PAT-2026-OLTRE-MV",
    date: "2024-03-15",
    includedCreditCents: 20_000,
  });

  const patItem = await h.findOpen(chiara, "Patente nautica gennaio 2024");
  await h.at("2024-03-15").bookkeeping.applyCredit({
    partyId: chiara,
    date: "2024-03-15",
    allocations: [{ openItemId: patItem.id, amountCents: 45_000 }],
    idempotencyKey: h.nextKey(),
  });
  const outingItems2024 = (await h.openItems(chiara, "receivable")).filter((i) =>
    i.description.startsWith("Uscita in barca"),
  );
  await h.at("2024-03-15").bookkeeping.applyCredit({
    partyId: chiara,
    date: "2024-03-15",
    allocations: outingItems2024.map((i) => ({ openItemId: i.id, amountCents: i.openCents })),
    idempotencyKey: h.nextKey(),
  });

  // Second €500 bank transfer toward Patente Oltre (€900 -> €400 remaining).
  await h.post("2024-03-18", "member_payment", {
    party: chiara,
    date: "2024-03-18",
    amountCents: 50_000,
    method: "bank_transfer",
    externalRef: "BON-2024-CHIARA-02",
    allocations: [{ openItemId: patItem.id, amountCents: 50_000 }],
  });

  // 7. Additional outings (2-student €75, 1-student €150, 3-student €50 cash) & settlements.
  await h.post("2024-04-06", "outing", {
    date: "2024-04-06",
    boat: b2,
    instructor: ivo,
    reimbursement: SCUOLA,
    participants: [
      { party: chiara, paidCash: false },
      { party: giulia, paidCash: true },
    ],
    notes: "Uscita extra patente (2 allievi)",
  });
  await h.post("2024-04-20", "outing", {
    date: "2024-04-20",
    boat: b1,
    instructor: ivo,
    reimbursement: SCUOLA,
    participants: [{ party: chiara, paidCash: false }],
    notes: "Uscita individuale pre-esame",
  });
  await h.post("2024-05-04", "outing", {
    date: "2024-05-04",
    boat: b3,
    instructor: matteo,
    reimbursement: SCUOLA,
    participants: [
      { party: chiara, paidCash: true },
      { party: davide, paidCash: true },
      { party: federica, paidCash: true },
    ],
    notes: "Uscita manovre a motore",
  });
  await h.post("2024-05-12", "member_payment", {
    party: chiara,
    date: "2024-05-12",
    amountCents: 40_000,
    method: "bank_transfer",
    externalRef: "BON-2024-CHIARA-03",
    allocations: [{ openItemId: patItem.id, amountCents: 40_000 }],
  });
  await h.post("2024-06-08", "outing", {
    date: "2024-06-08",
    boat: b2,
    instructor: ivo,
    reimbursement: SCUOLA,
    participants: [
      { party: chiara, paidCash: false },
      { party: sofia, paidCash: true },
    ],
    notes: "Uscita ripasso vela",
  });
  const aprilOuting1 = await h.findOpen(chiara, "2024-04-06");
  const aprilOuting2 = await h.findOpen(chiara, "2024-04-20");
  await h.post("2024-06-15", "member_payment", {
    party: chiara,
    date: "2024-06-15",
    amountCents: 15_000,
    method: "cash",
    allocations: [{ openItemId: aprilOuting2.id, amountCents: 15_000 }],
  });
  const juneOuting = await h.findOpen(chiara, "2024-06-08");
  await h.post("2024-07-06", "member_payment", {
    party: chiara,
    date: "2024-07-06",
    amountCents: 15_000,
    method: "bank_transfer",
    externalRef: "BON-2024-CHIARA-04",
    allocations: [
      { openItemId: aprilOuting1.id, amountCents: 7500 },
      { openItemId: juneOuting.id, amountCents: 7500 },
    ],
  });

  // 8. 2024-09-10: Year 2 renewal (Club + UISP for season 2025).
  await h.post("2024-09-10", "membership", {
    member: chiara,
    date: "2024-09-10",
    seasonYear: 2025,
    cards: ["CLUB", "UISP"],
    paidNow: false,
  });
  await h.settleAll(chiara, "2024-09-12", "bank_transfer");
  await h.issueCard(chiara, 2025, "UISP", "UISP-2025-00518", "2024-09-15");

  // 9. Corso Perfezionamento (€300) + 4 included outings (€200 credit) + 2 single outings.
  await h.post("2024-09-21", "course_enrollment", {
    member: chiara,
    course: perf2024,
    price: "VELA-PERF-2026",
    date: "2024-09-21",
    includedCreditCents: 20_000,
  });
  const perfCourseItem = await h.findOpen(chiara, "Corso vela perfezionamento settembre 2024");
  await h.post("2024-09-22", "member_payment", {
    party: chiara,
    date: "2024-09-22",
    amountCents: perfCourseItem.openCents,
    method: "bank_transfer",
    allocations: [{ openItemId: perfCourseItem.id, amountCents: perfCourseItem.openCents }],
  });

  for (const [idx, date] of (["2024-09-28", "2024-10-05", "2024-10-12", "2024-10-19"] as const).entries()) {
    await h.post(date, "outing", {
      date,
      boat: idx % 2 === 0 ? b1 : b3,
      instructor: matteo,
      reimbursement: SCUOLA,
      participants: [
        { party: chiara, paidCash: false },
        { party: davide, paidCash: true },
        { party: federica, paidCash: true },
      ],
      notes: `Perfezionamento uscita #${idx + 1}`,
    });
  }
  const perfOutings = (await h.openItems(chiara, "receivable")).filter((i) =>
    i.description.startsWith("Uscita in barca"),
  );
  await h.at("2024-10-20").bookkeeping.applyCredit({
    partyId: chiara,
    date: "2024-10-20",
    allocations: perfOutings.map((i) => ({ openItemId: i.id, amountCents: i.openCents })),
    idempotencyKey: h.nextKey(),
  });
  await h.post("2024-11-02", "outing", {
    date: "2024-11-02",
    boat: b2,
    instructor: ivo,
    reimbursement: SCUOLA,
    participants: [
      { party: chiara, paidCash: true },
      { party: giulia, paidCash: true },
      { party: sofia, paidCash: true },
    ],
    notes: "Uscita libera autunnale",
  });
  await h.post("2024-11-16", "outing", {
    date: "2024-11-16",
    boat: b1,
    instructor: ivo,
    reimbursement: SCUOLA,
    participants: [
      { party: chiara, paidCash: false },
      { party: giulia, paidCash: true },
    ],
    notes: "Uscita tecnica in coppia",
  });
  await h.settleAll(chiara, "2024-11-16", "pos_card", 113);

  // 10. 2025-01-25: Renews medical certificate.
  await h.addCert(chiara, "2025-01-20", "chiara-med-2025.pdf", "non_agonistico", {
    decision: "approved",
    on: "2025-01-25",
  });

  // 11. 3 lessons of Corso Avanzato (€80 × 3 = €240) + boat outings.
  for (const [idx, date] of (["2025-03-15", "2025-03-22", "2025-03-29"] as const).entries()) {
    await h.post(date, "course_enrollment", {
      member: chiara,
      course: avz2025,
      price: "VELA-AVANZATO-2026-G1",
      date,
    });
    await h.post(date, "outing", {
      date,
      boat: b4,
      instructor: ivo,
      reimbursement: SCUOLA,
      participants: [],
      notes: `Corso avanzato giornata ${idx + 1} (Chiara Conti)`,
    });
  }
  await h.settleAll(chiara, "2025-04-02", "bank_transfer");

  // 12. Independent boat rentals as member (€150/day) + refundable security deposit.
  await h.post("2025-05-03", "boat_rental", {
    party: chiara,
    boat: b4,
    date: "2025-05-03",
    depositCents: 20_000,
    depositMethod: "cash",
  });
  await h.post("2025-05-04", "deposit_release", {
    party: chiara,
    boat: b4,
    date: "2025-05-04",
    returnCents: 20_000,
    forfeitCents: 0,
    method: "cash",
    reason: "Barca riconsegnata in ordine",
  });
  await h.post("2025-05-24", "boat_rental", { party: chiara, boat: b4, date: "2025-05-24" });
  await h.post("2025-06-21", "boat_rental", { party: chiara, boat: b5, date: "2025-06-21" });
  await h.settleAll(chiara, "2025-06-25", "bank_transfer");

  // 13. Mid-year FIV card add-on for racing.
  await h.post("2025-06-05", "membership", {
    member: chiara,
    date: "2025-06-05",
    seasonYear: 2025,
    cards: ["FIV"],
    paidNow: true,
    paymentMethod: "bank_transfer",
  });
  await h.issueCard(chiara, 2025, "FIV", "FIV-2025-77310", "2025-06-09");

  // 14. Year 3 staggered renewal: Club + UISP in September 2025.
  await h.post("2025-09-10", "membership", {
    member: chiara,
    date: "2025-09-10",
    seasonYear: 2026,
    cards: ["CLUB", "UISP"],
    paidNow: true,
    paymentMethod: "bank_transfer",
  });
  await h.issueCard(chiara, 2026, "UISP", "UISP-2026-00612", "2025-09-15");

  // 15. FIV renewed in January 2026 + competitive medical cert.
  await h.post("2026-01-12", "membership", {
    member: chiara,
    date: "2026-01-12",
    seasonYear: 2026,
    cards: ["FIV"],
    paidNow: true,
    paymentMethod: "bank_transfer",
  });
  await h.issueCard(chiara, 2026, "FIV", "FIV-2026-88412", "2026-01-16");
  await h.addCert(chiara, "2026-01-10", "chiara-agonistico-2026.pdf", "agonistico", {
    decision: "approved",
    on: "2026-01-12",
  });

  // 16. 2026-02-01: Promoted to instructor.
  await h.at("2026-02-01", makeActor("usr_sara", "admin")).directory.updateParty(chiara, {
    tags: ["member", "instructor"],
  });

  // 17. Spring 2026: Teaches €200, rents €75 (instructor discount) -> club pays Chiara net €125.
  const springOutings: readonly [string, string, string][] = [
    ["2026-03-21", b1, SCUOLA],
    ["2026-04-04", b2, SCUOLA],
    ["2026-04-18", b4, CROCIERA],
    ["2026-05-09", b5, CROCIERA],
  ];
  for (const [date, boat, reimbursement] of springOutings) {
    await h.post(date, "outing", {
      date,
      boat,
      instructor: chiara,
      reimbursement,
      participants: [
        { party: giulia, paidCash: true },
        { party: davide, paidCash: true },
      ],
      notes: "Lezione guidata da Chiara",
    });
  }
  await h.post("2026-04-25", "boat_rental", { party: chiara, boat: b4, date: "2026-04-25" });
  await h.settleInstructor(chiara, "2026-05-31", "bank_transfer", true);

  // 18. Summer 2026: Teaches €80, rents €225 (3 × €75) -> single two-way settlement nets €80 & collects €145.
  for (const date of ["2026-06-13", "2026-06-27"] as const) {
    await h.post(date, "outing", {
      date,
      boat: b1,
      instructor: chiara,
      reimbursement: SCUOLA,
      participants: [
        { party: sofia, paidCash: true },
        { party: federica, paidCash: true },
      ],
      notes: "Corso estivo",
    });
  }
  for (const [date, boat] of [
    ["2026-06-20", b4],
    ["2026-07-04", b5],
    ["2026-07-18", b4],
  ] as const) {
    await h.post(date, "boat_rental", { party: chiara, boat, date });
  }
  await h.settleInstructor(chiara, "2026-07-31", "bank_transfer", true);

  // 19. September 2026: Season 2027 Club + UISP renewal; live open nettable balance (€100 AP vs €75 AR).
  await h.post("2026-09-08", "membership", {
    member: chiara,
    date: "2026-09-08",
    seasonYear: 2027,
    cards: ["CLUB", "UISP"],
    paidNow: true,
    paymentMethod: "bank_transfer",
  });
  await h.issueCard(chiara, 2027, "UISP", "UISP-2027-00701", "2026-09-12");

  await h.post("2026-10-10", "outing", {
    date: "2026-10-10",
    boat: b2,
    instructor: chiara,
    reimbursement: SCUOLA,
    participants: [
      { party: giulia, paidCash: true },
      { party: sofia, paidCash: true },
    ],
    notes: "Uscita autunnale",
  });
  await h.post("2026-10-24", "outing", {
    date: "2026-10-24",
    boat: b4,
    instructor: chiara,
    reimbursement: CROCIERA,
    participants: [
      { party: giulia, paidCash: true },
      { party: davide, paidCash: true },
    ],
    notes: "Crociera di fine stagione",
  });
  await h.post("2026-11-07", "boat_rental", { party: chiara, boat: b4, date: "2026-11-07" });

  return chiara;
}

async function seedSupportingClubActivity(
  h: Harness,
  ids: {
    boats: Record<string, string>;
    courses: Record<string, string>;
    instructors: Record<string, string>;
    members: Record<string, string>;
    suppliers: Record<string, string>;
    customers: Record<string, string>;
    nonMember: string;
    federations: Record<string, string>;
  },
) {
  const memberIds = Object.values(ids.members);
  const instIds = Object.values(ids.instructors);
  const boatList = ["B1", "B2", "B3", "B4", "B5", "B6"].map((c) => ids.boats[c] ?? "");
  const sara = makeActor("usr_sara", "admin");
  const ivoActor = makeActor("usr_ivo", "instructor");

  // Course enrollments across 2024–2026.
  const enrollments: readonly [string, string, string, string | undefined, string][] = [
    ["2024-01-22", ids.members.giulia ?? "", ids.courses["PAT-2024-01"] ?? "", "entro_motore", "PAT-2026-ENTRO-M"],
    ["2024-01-24", ids.members.davide ?? "", ids.courses["PAT-2024-01"] ?? "", "oltre_motore", "PAT-2026-OLTRE-M"],
    ["2024-05-11", ids.members.sofia ?? "", ids.courses["VELA-BASE-2024-05"] ?? "", undefined, "VELA-BASE-2026"],
    ["2024-05-11", ids.members.beatrice ?? "", ids.courses["VELA-BASE-2024-05"] ?? "", undefined, "VELA-BASE-2026"],
    ["2024-05-12", ids.members.tommaso ?? "", ids.courses["VELA-BASE-2024-05"] ?? "", undefined, "VELA-BASE-2026"],
    ["2024-09-21", ids.members.federica ?? "", ids.courses["VELA-PERF-2024-09"] ?? "", undefined, "VELA-PERF-2026"],
    [
      "2025-02-01",
      ids.members.valentina ?? "",
      ids.courses["PAT-2025-02"] ?? "",
      "entro_motore_vela",
      "PAT-2026-ENTRO-MV",
    ],
    ["2025-02-03", ids.members.filippo ?? "", ids.courses["PAT-2025-02"] ?? "", "entro_motore", "PAT-2026-ENTRO-M"],
    [
      "2025-02-04",
      ids.members.camilla ?? "",
      ids.courses["PAT-2025-02"] ?? "",
      "oltre_motore_vela",
      "PAT-2026-OLTRE-MV",
    ],
    ["2025-06-14", ids.members.lorenzo ?? "", ids.courses["VELA-SPIN-2025-06"] ?? "", undefined, "VELA-SPINNAKER-2026"],
    [
      "2025-06-14",
      ids.instructors.matteo ?? "",
      ids.courses["VELA-SPIN-2025-06"] ?? "",
      undefined,
      "VELA-SPINNAKER-2026-IST",
    ],
    ["2026-04-11", ids.members.anna ?? "", ids.courses["VELA-BASE-2026-04"] ?? "", undefined, "VELA-BASE-2026"],
    ["2026-04-11", ids.members.simone ?? "", ids.courses["VELA-BASE-2026-04"] ?? "", undefined, "VELA-BASE-2026"],
    ["2026-04-12", ids.members.martina ?? "", ids.courses["VELA-BASE-2026-04"] ?? "", undefined, "VELA-BASE-2026"],
    [
      "2026-09-12",
      ids.members.riccardo ?? "",
      ids.courses["VELA-AVANZATO-2026-09"] ?? "",
      undefined,
      "VELA-AVANZATO-2026-G1",
    ],
    [
      "2026-10-02",
      ids.members.michela ?? "",
      ids.courses["PAT-2026-10"] ?? "",
      "ext_entro_motore_to_oltre_motore",
      "PAT-2026-EXT-EM-OM",
    ],
  ];
  for (const [date, memberId, courseId, variant, price] of enrollments) {
    await h.post(date, "course_enrollment", {
      member: memberId,
      course: courseId,
      ...(variant ? { variant } : {}),
      price,
      date,
    });
    await h.settleAll(memberId, date, "bank_transfer");
  }

  // Bi-weekly club outings across 2024, 2025, 2026 (including a >€400 month for Ivo in July 2026).
  const activeForYear = (year: number) =>
    MEMBER_SPECS.filter((m) => (m.seasons as readonly number[]).includes(year)).map((m) => ids.members[m.key] ?? "");

  for (const year of [2024, 2025, 2026] as const) {
    const pool = activeForYear(year);
    const months = year === 2026 ? [3, 4, 5, 6, 7, 8, 9, 10] : [4, 5, 6, 7, 8, 9, 10];
    let idx = 0;
    for (const month of months) {
      for (const day of [6, 20]) {
        const date = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        const boat = boatList[idx % boatList.length] ?? "";
        const isCruise = idx % 3 === 0;
        const instructor = instIds[idx % instIds.length] ?? "";
        const count = (idx % 3) + 2;
        const participants = Array.from({ length: count }, (_, offset) => ({
          party: pool[(idx * 2 + offset) % pool.length] ?? "",
          paidCash: (idx + offset) % 2 === 0,
        }));
        await h.post(date, "outing", {
          date,
          boat,
          instructor,
          reimbursement: isCruise ? CROCIERA : SCUOLA,
          participants,
          notes: `${isCruise ? "Crociera" : "Uscita scuola"} ${month}/${year}`,
        });
        for (const p of participants) {
          if (!p.paidCash && idx % 5 !== 0) {
            await h.settleAll(
              p.party,
              date,
              idx % 4 === 0 ? "pos_card" : "bank_transfer",
              idx % 4 === 0 ? 75 : undefined,
            );
          }
        }
        idx++;
      }
    }

    // Extra July 2026 outings for Ivo so he exceeds the €400/month RASD reimbursement cap.
    if (year === 2026) {
      for (const day of ["02", "09", "16", "23", "26", "28", "30"] as const) {
        await h.post(`2026-07-${day}`, "outing", {
          date: `2026-07-${day}`,
          boat: ids.boats.B4 ?? "",
          instructor: ids.instructors.ivo ?? "",
          reimbursement: CROCIERA,
          participants: [
            { party: ids.members.nicola ?? "", paidCash: true },
            { party: ids.members.alessandro ?? "", paidCash: true },
          ],
          notes: "Settimana intensiva crociera luglio",
        });
      }
      await h.settleInstructor(ids.instructors.ivo ?? "", "2026-07-31", "bank_transfer", true);
    }

    // Settle remaining member receivables & instructor payables at year end.
    for (const memberId of memberIds) {
      if (memberId === ids.members.gabriele && year === 2025) continue; // left for write-off
      if (year === 2026 && (memberId === ids.members.riccardo || memberId === ids.members.simone)) continue;
      await h.settleAll(memberId, `${year}-11-20`, "bank_transfer");
    }
    for (const instructorId of instIds) {
      await h.settleInstructor(instructorId, `${year}-11-25`, "bank_transfer", true);
    }

    // Member & commercial rentals + expenses + supplier AP + treasury.
    await h.post(`${year}-05-18`, "boat_rental", {
      party: ids.instructors.ivo ?? "",
      boat: ids.boats.B4 ?? "",
      date: `${year}-05-18`,
    });
    await h.post(`${year}-06-12`, "boat_rental", {
      party: ids.members.nicola ?? "",
      boat: ids.boats.B5 ?? "",
      date: `${year}-06-12`,
    });
    await h.settleAll(ids.members.nicola ?? "", `${year}-06-15`, "bank_transfer");

    // Non-member commercial outing + rental with partial deposit forfeiture.
    await h.post(`${year}-07-11`, "outing", {
      date: `${year}-07-11`,
      boat: ids.boats.B4 ?? "",
      instructor: ids.instructors.matteo ?? "",
      reimbursement: CROCIERA,
      participants: [{ party: ids.nonMember, paidCash: false }],
      notes: "Uscita ospite non socio",
    });
    await h.post(`${year}-07-18`, "boat_rental", {
      party: ids.nonMember,
      boat: ids.boats.B5 ?? "",
      date: `${year}-07-18`,
      depositCents: 20_000,
      depositMethod: "cash",
    });
    await h.post(`${year}-07-19`, "deposit_release", {
      party: ids.nonMember,
      boat: ids.boats.B5 ?? "",
      date: `${year}-07-19`,
      returnCents: 15_000,
      forfeitCents: 5000,
      method: "cash",
      reason: "Danno parabola di prua",
    });
    await h.settleAll(ids.nonMember, `${year}-07-22`, "bank_transfer");

    // Corporate sales (L. 398/1991 commercial VAT).
    const techInvoice = await h.post(`${year}-06-03`, "commercial_sale", {
      customer: ids.customers.lariotech ?? "",
      date: `${year}-06-03`,
      description: `Team building vela ${year}`,
      totalCents: 183_000,
      incomeAccountCode: "4110",
      dueDate: `${year}-07-03`,
      invoiceRef: `FT-${year}-01`,
      paidNow: false,
    });
    void techInvoice;
    await h.settleAll(ids.customers.lariotech ?? "", `${year}-06-28`, "bank_transfer");

    await h.post(`${year}-09-10`, "commercial_sale", {
      customer: ids.customers.rivastudio ?? "",
      date: `${year}-09-10`,
      description: `Regata aziendale ${year}`,
      totalCents: 122_000,
      incomeAccountCode: "4110",
      dueDate: `${year}-10-10`,
      invoiceRef: `FT-${year}-02`,
      paidNow: year !== 2026,
      ...(year !== 2026 ? { paymentMethod: "bank_transfer" } : {}),
    });

    // Operating expenses (direct & supplier AP).
    await h.post(`${year}-03-10`, "expense", {
      date: `${year}-03-10`,
      supplier: ids.suppliers.assicurazioni ?? "",
      expenseAccountCode: "5030",
      amountCents: 180_000,
      fiscalNature: "institutional",
      paidNow: true,
      paymentMethod: "bank_transfer",
      invoiceRef: `ASS-${year}`,
      notes: `Polizza flotta e affiliazione ${year}`,
    });
    await h.post(`${year}-04-14`, "expense", {
      date: `${year}-04-14`,
      supplier: ids.suppliers.cantiere ?? "",
      expenseAccountCode: "5040",
      amountCents: 95_000,
      fiscalNature: "institutional",
      boat: ids.boats.B1 ?? "",
      paidNow: false,
      invoiceRef: `CAN-${year}-01`,
      notes: `Carene e ormeggi ${year}`,
    });
    const cantiereItem = await h.findOpen(ids.suppliers.cantiere ?? "", `Carene e ormeggi ${year}`, "payable");
    await h.post(`${year}-05-02`, "supplier_payment", {
      supplier: ids.suppliers.cantiere ?? "",
      date: `${year}-05-02`,
      apAllocations: [{ openItemId: cantiereItem.id, amountCents: cantiereItem.openCents }],
      method: "bank_transfer",
      externalRef: `BON-CAN-${year}`,
    });
    await h.post(`${year}-05-20`, "expense", {
      date: `${year}-05-20`,
      supplier: ids.suppliers.veleria ?? "",
      expenseAccountCode: "5040",
      amountCents: 42_000,
      fiscalNature: "institutional",
      paidNow: true,
      paymentMethod: "bank_transfer",
      invoiceRef: `VEL-${year}-01`,
      notes: `Riparazione vele ${year}`,
    });
    await h.post(`${year}-08-05`, "expense", {
      date: `${year}-08-05`,
      expenseAccountCode: "5050",
      amountCents: 35_000,
      fiscalNature: "institutional",
      paidNow: true,
      paymentMethod: "bank_transfer",
      notes: `Utenze e cancelleria sede ${year}`,
    });

    // Cash deposit to bank, POS payout clearance, and federation fee forwarding.
    await h.post(`${year}-08-15`, "cash_deposit", {
      date: `${year}-08-15`,
      amountCents: 50_000,
      notes: `Versamento incassi estivi ${year}`,
    });
    const tb = await h.at(`${year}-11-28`).books.trialBalance({ year });
    const posRow = tb.lines.find((r) => r.code === "1030");
    if (posRow && posRow.closingCents > 0) {
      await h.post(`${year}-11-28`, "card_payout", {
        date: `${year}-11-28`,
        provider: "pos_card",
        grossCents: posRow.closingCents,
        batchFeeCents: Math.min(250, Math.max(10, Math.round(posRow.closingCents * 0.005))),
      });
    }
    for (const [fedCode, note] of [
      ["UISP", "UISP"],
      ["FIV", "FIV"],
    ] as const) {
      const fedId = ids.federations[fedCode] ?? "";
      const bal = (await h.at(`${year}-12-01`).bookkeeping.partyStatement(fedId)).summary.payableDueCents;
      if (bal > 0) {
        await h.post(`${year}-12-01`, "federation_remittance", {
          federation: fedId,
          date: `${year}-12-01`,
          amountCents: bal,
          notes: `Riversamento tessere ${note} ${year}`,
        });
      }
    }

    // Bad-weather discount & cash refund in 2024; write-off in 2025; voided outing in 2026.
    if (year === 2024) {
      await h.post("2024-08-22", "member_refund", {
        party: ids.members.tommaso ?? "",
        date: "2024-08-22",
        incomeAccountCode: "4030",
        amountCents: 2500,
        refundNow: true,
        method: "cash",
        reason: "Uscita annullata per temporale",
      });
    }
    if (year === 2025) {
      const unpaid = await h.openItems(ids.members.gabriele ?? "", "receivable");
      if (unpaid.length > 0) {
        await h.post("2025-12-10", "write_off", {
          party: ids.members.gabriele ?? "",
          date: "2025-12-10",
          openItems: unpaid.map((i) => i.id),
          boardResolutionRef: "CD 4/2025",
        });
      }
    }
    if (year === 2026) {
      const mistake = await h.post("2026-08-12", "outing", {
        date: "2026-08-12",
        boat: ids.boats.B3 ?? "",
        instructor: ids.instructors.ivo ?? "",
        reimbursement: SCUOLA,
        participants: [{ party: ids.members.martina ?? "", paidCash: false }],
        notes: "Inserimento errato (annullato)",
      });
      await h.at("2026-08-13").bookkeeping.voidOperation(mistake.operation.id, "Data duplicata");
    }

    // Close 2024 and 2025 fiscal years once all their entries are posted.
    if (year < 2026) {
      await h.at(`${year + 1}-02-15`).bookkeeping.closePeriod(year);
    }
  }

  // Pending-payment renewal (2026) and unissued federation cards.
  await h.post("2026-11-18", "membership", {
    member: ids.members.martina ?? "",
    date: "2026-11-18",
    seasonYear: 2027,
    cards: ["CLUB", "UISP"],
    paidNow: false,
  });

  // Reconcile the first 5 bank (1010) postings of 2026.
  const bankReg = await h.at("2026-12-01").books.accountRegister("1010", { year: 2026 });
  const toReconcile = bankReg.lines.slice(0, 5).map((l) => l.id);
  if (toReconcile.length > 0) {
    await h.at("2026-12-01").books.reconcile({ accountCode: "1010", postingIds: toReconcile, reconciled: true });
  }

  // Live workbench drafts (staff + AI channel).
  await h.post(
    "2026-12-10",
    "membership",
    {
      member: ids.members.anna ?? "",
      date: "2026-12-10",
      seasonYear: 2027,
      cards: ["CLUB", "UISP"],
      paidNow: false,
    },
    ivoActor,
  );
  await h.post(
    "2026-12-12",
    "expense",
    {
      date: "2026-12-12",
      supplier: ids.suppliers.veleria ?? "",
      expenseAccountCode: "5040",
      amountCents: 18_500,
      fiscalNature: "institutional",
      paidNow: false,
      invoiceRef: "VEL-2026-19",
      notes: "Bozza da assistente AI: stecca randa B2",
    },
    makeActor("usr_alice", "owner", "mcp_agent"),
  );

  // Live workbench join requests (1 new with PDF cert, 1 duplicate email match for Lorenzo).
  await h.submitJoin("2026-12-14", {
    firstName: "Elena",
    lastName: "Nuova",
    birthDate: "1996-03-22",
    birthPlace: "Lecco",
    birthProvince: null,
    taxCode: "NVOLNE96C62E507Q",
    address: "Via Mazzini 8",
    postalCode: "23900",
    city: "Lecco",
    province: null,
    country: "IT",
    phone: "+39 340 1122334",
    email: "elena.nuova@example.com",
    guardianName: null,
    initiative: null,
    statuteAccepted: true,
    consents: { photo_video: true },
    privacyNoticeVersion: "2026-12",
    seasonYear: 2027,
    cards: ["CLUB", "UISP"],
    paymentMethodHint: "bank_transfer",
    medicalCert: { ...pdfFile("elena-nuova-cert.pdf"), issuedOn: "2026-11-20", kind: "non_agonistico" },
  });
  await h.submitJoin("2026-12-15", {
    firstName: "Lorenzo",
    lastName: "Bianchi",
    birthDate: "1991-03-12",
    birthPlace: "Como",
    birthProvince: null,
    taxCode: null,
    address: "Via Garibaldi 19",
    postalCode: "22100",
    city: "Como",
    province: null,
    country: "IT",
    phone: "+39 333 9988776",
    email: "lorenzo@example.com",
    guardianName: null,
    initiative: null,
    statuteAccepted: true,
    consents: { photo_video: false },
    privacyNoticeVersion: "2026-12",
    seasonYear: 2027,
    cards: ["CLUB", "UISP"],
    paymentMethodHint: "bank_transfer",
  });

  // Live medical cert queue: 2 pending, 1 rejected, 1 expiring soon.
  await h.addCert(ids.members.giulia ?? "", "2026-12-01", "giulia-med-2026.pdf", "agonistico");
  await h.addCert(ids.members.anna ?? "", "2026-12-05", "anna-med-2026.pdf", "non_agonistico");
  await h.addCert(ids.members.simone ?? "", "2026-11-15", "simone-blurry.pdf", "non_agonistico", {
    decision: "rejected",
    on: "2026-11-18",
    reason: "Timbro del medico non leggibile",
  });
  await h.addCert(ids.members.davide ?? "", "2026-01-05", "davide-expiring.pdf", "non_agonistico", {
    decision: "approved",
    on: "2026-01-06",
  });
  // Keep `sara` referenced cleanly for future approvals.
  void sara;
}

/**
 * Seeds a realistic 3-year sailing school (`vela-demo`, 2024–2026) with Chiara Conti's
 * complete member-to-instructor lifecycle, ~30 parties, ~200+ operations, closed 2024/2025
 * periods, and live 2026 workbench items. Idempotent: skips if operations already exist.
 */
export async function seedRealisticDemo({
  db,
  storage,
  password = DEMO_ORG.password,
}: {
  db: Db;
  storage: StoragePort;
  password?: string;
}) {
  await seedDemoOrgShell(db, {
    organization: { id: DEMO_ORG.id, name: DEMO_ORG.name, slug: DEMO_ORG.slug, metadata: DEMO_ORG.metadata },
    users: DEMO_ORG.users,
    members: DEMO_ORG.members,
    password,
  });

  const h = createHarness(db, storage);
  const existing = await h.tenantDb.bookkeeping.listOperations({ limit: 1 });
  if (existing.length > 0) return { skipped: true as const, orgSlug: DEMO_ORG.slug };

  // Backdate all seeded prices so 2024 and 2025 resolve catalog prices seamlessly.
  const prices = await h.at("2024-01-01").bookkeeping.listPrices();
  for (const price of prices) {
    await h.at("2024-01-01").bookkeeping.updatePrice(price.code, { validFrom: "2024-01-01" });
  }

  // Fleet: add a chartered cruising boat alongside seeded B1–B5.
  await h.at("2024-01-02").fleet.saveBoat({
    code: "B6",
    name: "Bavaria 40 Charter",
    chartered: true,
    tags: ["crociera", "charter"],
    active: true,
  });
  const boatRows = await h.tenantDb.fleet.listBoats();
  const boats = Object.fromEntries(boatRows.map((b) => [b.code, b.id]));

  // Courses: instantiate editions for 2024–2026 alongside seeded templates/courses.
  const templates = await h.tenantDb.courses.listTemplates();
  const tplByCode = new Map(templates.map((t) => [t.code, t.id]));
  for (const spec of COURSE_SPECS) {
    await h.at("2024-01-02").courses.instantiateCourse({
      templateId: tplByCode.get(spec.tpl) ?? null,
      code: spec.code,
      name: spec.name,
      startDate: spec.startDate,
      defaultPriceCode: null,
      defaultPriceCents: null,
      participants: [],
    });
  }
  const courseRows = await h.tenantDb.courses.listCourses();
  const courses = Object.fromEntries(courseRows.map((c) => [c.code, c.id]));

  const fedRows = await h.tenantDb.directory.searchParties({
    query: "",
    filterTag: "federation",
    activeMemberOn: "2024-01-01",
    limit: 10,
  });
  const federations = Object.fromEntries(fedRows.map((f) => [f.code ?? f.displayName, f.id]));

  // Instructors (Ivo linked to usr_ivo).
  const dir = h.at("2024-01-05").directory;
  const instructors: Record<string, string> = {};
  for (const [key, name, email, birthDate] of [
    ["ivo", "Ivo Istruttore", "ivo@example.com", "1984-05-14"],
    ["matteo", "Matteo Righetti", "matteo.righetti@example.com", "1981-09-22"],
    ["elena", "Elena Ferri", "elena.ferri@example.com", "1987-02-10"],
  ] as const) {
    const p = await dir.createParty({
      kind: "person",
      displayName: name,
      email,
      birthDate,
      tags: ["member", "instructor"],
      idempotencyKey: h.nextKey(),
    });
    instructors[key] = p.id;
    for (const season of [2024, 2025, 2026]) {
      const date = season === 2024 ? "2024-01-05" : `${season - 1}-09-10`;
      await h.post(date, "membership", {
        member: p.id,
        date,
        seasonYear: season,
        cards: ["CLUB", "UISP"],
        paidNow: true,
        paymentMethod: "bank_transfer",
      });
      await h.issueCard(p.id, season, "UISP", `UISP-${season}-I-${key.toUpperCase()}`, date);
    }
    await h.addCert(p.id, "2026-03-01", `${key}-med-2026.pdf`, "agonistico", {
      decision: "approved",
      on: "2026-03-02",
    });
  }
  await h.tenantDb.directory.setPartyUser(instructors.ivo ?? "", "usr_ivo");

  // Suppliers, commercial customers, and non-member guest.
  const suppliers: Record<string, string> = {};
  for (const s of SUPPLIERS) {
    const p = await dir.createParty({
      kind: "organization",
      displayName: s.name,
      vatNumber: s.vatNumber,
      tags: ["supplier"],
      idempotencyKey: h.nextKey(),
    });
    suppliers[s.key] = p.id;
  }
  const customers: Record<string, string> = {};
  for (const c of CUSTOMERS) {
    const p = await dir.createParty({
      kind: "organization",
      displayName: c.name,
      vatNumber: c.vatNumber,
      tags: ["customer"],
      idempotencyKey: h.nextKey(),
    });
    customers[c.key] = p.id;
  }
  const nonMember = (
    await dir.createParty({
      kind: "person",
      displayName: "Andrea Ospite",
      email: "andrea.ospite@example.com",
      birthDate: "1990-06-01",
      tags: ["customer"],
      idempotencyKey: h.nextKey(),
    })
  ).id;

  // Fellow members with cards across 2024–2026 (including minor Luca paid by Paola Verdi).
  const members: Record<string, string> = {};
  for (const [index, spec] of MEMBER_SPECS.entries()) {
    const p = await dir.createParty({
      kind: "person",
      displayName: spec.name,
      email: spec.email,
      birthDate: spec.birthDate,
      taxCode: spec.taxCode,
      tags: ["member"],
      idempotencyKey: h.nextKey(),
    });
    members[spec.key] = p.id;
    for (const season of spec.seasons) {
      const date = season === 2027 ? "2026-09-12" : `${season}-01-1${(index % 8) + 1}`;
      const payer = spec.key === "luca" ? { name: "Paola Verdi", taxCode: "VRDPLA80A41H501X" } : undefined;
      await h.post(date, "membership", {
        member: p.id,
        date,
        seasonYear: season,
        cards: ["CLUB", "UISP"],
        paidNow: true,
        paymentMethod: "bank_transfer",
        ...(payer ? { payer } : {}),
      });
      // Leave 2 recent 2026 UISP cards unregistered so Federation cards tab is populated.
      if (!(season === 2026 && (spec.key === "martina" || spec.key === "simone"))) {
        await h.issueCard(p.id, season, "UISP", `UISP-${season}-${100 + index}`, date);
      }
      if (spec.fiv && season <= 2026) {
        const fivDate = `${season}-01-2${index % 9}`;
        await h.post(fivDate, "membership", {
          member: p.id,
          date: fivDate,
          seasonYear: season,
          cards: ["FIV"],
          paidNow: true,
          paymentMethod: "bank_transfer",
          ...(payer ? { payer } : {}),
        });
        await h.issueCard(p.id, season, "FIV", `FIV-${season}-${200 + index}`, fivDate);
      }
    }
    if (index < 6 && spec.key !== "giulia" && spec.key !== "davide") {
      await h.addCert(p.id, "2026-04-10", `${spec.key}-med-2026.pdf`, "non_agonistico", {
        decision: "approved",
        on: "2026-04-11",
      });
    }
  }
  await h.tenantDb.directory.setPartyUser(members.lorenzo ?? "", "usr_lorenzo");
  // Paola is not a member herself: she acts for Luca, and for his sister who has yet to join.
  const nina = await dir.createParty({
    kind: "person",
    displayName: "Nina Verdi",
    birthDate: "2018-05-20",
    tags: [],
    idempotencyKey: h.nextKey(),
  });
  for (const id of [members.luca ?? "", nina.id]) await h.tenantDb.directory.addPartyGrant(id, "mem_demo_paola");

  // Hero lifecycle: Chiara Conti (2024 → 2025 → 2026).
  const chiaraId = await seedChiaraLifecycle(h, { boats, courses, instructors, members });

  // Supporting 3-year sailing school operations.
  await seedSupportingClubActivity(h, {
    boats,
    courses,
    instructors,
    members,
    suppliers,
    customers,
    nonMember,
    federations,
  });

  // Enrich CRM data: decoupled preferred email, multiple phones/addresses/identifiers, consents & saved segments.
  await h.tenantDb.crm.replacePartyContacts(chiaraId, [
    { channel: "email", value: "chiara@example.com", label: "personal", isPreferred: false },
    { channel: "email", value: "chiara.vela@example.com", label: "work", isPreferred: true },
    { channel: "phone", value: "+39 333 4567890", label: "mobile", isPreferred: true },
    { channel: "phone", value: "+39 031 5550199", label: "emergency", isPreferred: false },
  ]);
  await h.tenantDb.crm.replacePartyAddresses(chiaraId, [
    {
      label: "residence",
      street: "Via Volta 24",
      postalCode: "22100",
      city: "Como",
      province: "CO",
      country: "IT",
      isPrimary: true,
    },
    {
      label: "domicile",
      street: "Lungolago Trieste 8",
      postalCode: "22100",
      city: "Como",
      province: "CO",
      country: "IT",
      isPrimary: false,
    },
  ]);
  await h.tenantDb.crm.replacePartyIdentifiers(chiaraId, [
    { kind: "codice_fiscale", value: "CNTCHR93L58C933F", isPrimary: true },
    {
      kind: "licence",
      value: "CO-OMV-2024-0412",
      issuer: "Capitaneria di Porto",
      issuedOn: "2024-07-15",
      expiresOn: "2034-07-15",
      isPrimary: false,
    },
  ]);
  await h.tenantDb.directory.updateParty(chiaraId, { crmTags: ["regata", "patente-oltre"] });
  await h.tenantDb.crm.upsertPartyConsents(
    chiaraId,
    [
      { purposeCode: "newsletter", granted: true },
      { purposeCode: "course_offers", granted: true },
      { purposeCode: "photo_video", granted: true },
    ],
    { source: "portal", noticeVersion: "2026-12", updatedAt: Date.parse("2026-02-01T10:00:00Z") },
  );

  // Varied marketing consents across seeded members (anna & simone opt in; martina opts out of course_offers).
  for (const [index, spec] of MEMBER_SPECS.entries()) {
    const memberId = members[spec.key];
    if (!memberId) continue;
    await h.tenantDb.crm.upsertPartyConsents(
      memberId,
      [
        { purposeCode: "newsletter", granted: spec.key !== "martina" },
        { purposeCode: "course_offers", granted: spec.key === "anna" || spec.key === "simone" || index % 2 === 0 },
        { purposeCode: "photo_video", granted: index % 3 !== 0 },
      ],
      { source: "join_form", noticeVersion: "2026-12", updatedAt: Date.parse("2026-04-12T10:00:00Z") },
    );
  }

  // Two saved configurable CRM segments (not hardcoded in app logic).
  const baseTpl = templates.find((t) => t.code === "VELA-BASE")?.id ?? "VELA-BASE";
  const perfTpl = templates.find((t) => t.code === "VELA-PERF")?.id ?? "VELA-PERF";
  await h.tenantDb.crm.saveSegment({
    name: "Corso Base 2026 → Offerta Perfezionamento",
    description: "2026 Base course alumni who have not taken Perfezionamento and opted into course offers",
    matchMode: "all",
    rules: [
      { type: "course_template", operator: "attended", templateId: baseTpl, year: 2026 },
      { type: "course_template", operator: "not_attended", templateId: perfTpl },
      { type: "consent", purposeCode: "course_offers", granted: true },
      { type: "contact", channel: "email", present: true },
    ],
    createdByUserId: "usr_alice",
  });
  await h.tenantDb.crm.saveSegment({
    name: "Newsletter soci attivi",
    description: "Active members subscribed to the club newsletter with an email address",
    matchMode: "all",
    rules: [
      { type: "membership_card", operator: "has_active" },
      { type: "consent", purposeCode: "newsletter", granted: true },
      { type: "contact", channel: "email", present: true },
    ],
    createdByUserId: "usr_alice",
  });

  const ops = await h.tenantDb.bookkeeping.listOperations({ limit: 500 });
  return { skipped: false as const, orgSlug: DEMO_ORG.slug, operationCount: ops.length };
}

import 'dotenv/config';
import app from './app.js';
import { connectDB } from './config/db.js';
import { LoanScheme } from './models/LoanScheme.js';
import { User } from './models/User.js';
import { Member } from './models/Member.js';
import { generateCode } from './services/codeSequence.js';
import { StockProduct } from './models/StockProduct.js';
import { EmiPayment } from './models/EmiPayment.js';
import { autoSettleAll } from './services/autoSettle.js';
import { autoAttendanceFor } from './controllers/hrController.js';
import { syncEmployeesFromUsers } from './services/employeeSync.js';
import { kycFlags } from './models/Member.js';
import { startOfToday } from './utils/http.js';
import { RoomRent } from './models/HrExtra.js';
import { CashEntry } from './models/CashEntry.js';
import { ensureSupervisorSeed } from './services/seedSupervisorHelper.js';
import { ensureMemberSeed } from './services/seedMemberHelper.js';

// Every session token is signed with JWT_SECRET. Without it the API must not start (there is no fallback secret).
if (!process.env.JWT_SECRET) {
  console.error('JWT_SECRET is not set. Set it in backend/.env and start again.');
  process.exit(1);
}

const port = process.env.PORT || 5000;

// One-time data fix, idempotent: the "Prime loan" type was replaced by "MSME loan".
async function migrate() {
  const res = await LoanScheme.updateMany({ loanType: 'prime' }, { $set: { loanType: 'msme' } });
  if (res.modifiedCount) console.log(`Migrated ${res.modifiedCount} loan scheme(s): prime -> msme`);

  // Stock products made before brand / model / category existed: the old name becomes the brand (head office stock).
  const oldProducts = await StockProduct.collection.find({ brand: { $exists: false } }).toArray();
  for (const p of oldProducts) {
    // eslint-disable-next-line no-await-in-loop
    await StockProduct.collection.updateOne({ _id: p._id }, { $set: { brand: p.name, model: p.name, variant: '', category: p.category || 'Other' } });
  }
  if (oldProducts.length) console.log(`Updated ${oldProducts.length} stock product(s) to the new product fields`);
  await StockProduct.syncIndexes();
  await EmiPayment.syncIndexes();
  await Member.syncIndexes();

  // Every user gets a staff ID (oldest first).
  const users = await User.find({ employeeCode: { $exists: false } }).sort({ createdAt: 1 }).select('_id');
  for (const u of users) {
    // eslint-disable-next-line no-await-in-loop
    await User.updateOne({ _id: u._id, employeeCode: { $exists: false } }, { $set: { employeeCode: await generateCode('employee') } });
  }
  if (users.length) console.log(`Assigned employee codes to ${users.length} user(s)`);
  // the payments to a messenger have their own Cashbook line (they were under Room rent)
  const messengerEntries = (await RoomRent.find({ kind: 'messenger', cashEntry: { $exists: true } }).select('cashEntry').lean()).map((r) => r.cashEntry);
  if (messengerEntries.length) {
    const moved = await CashEntry.updateMany({ _id: { $in: messengerEntries }, category: 'room_rent' }, { $set: { category: 'messenger_payment' } });
    if (moved.modifiedCount) console.log(`Moved ${moved.modifiedCount} messenger payment(s) to their own Cashbook line`);
  }
  // every staff login gets its HR record, so the HR sections are not empty for the staff that existed before them
  const madeEmployees = await syncEmployeesFromUsers();
  if (madeEmployees) console.log(`Made ${madeEmployees} HR employee record(s) from the staff logins`);

  // The review flags of the members (a document waits / was rejected) for the numbers in the menu: set once for the members saved before the flags existed.
  const noFlags = Member.collection.find({ kycPending: { $exists: false }, 'kycKeys.0': { $exists: true } }, { projection: { kycKeys: 1, kycDocs: 1 } }).batchSize(100);
  let flagged = 0;
  let ops = [];
  for await (const m of noFlags) {
    ops.push({ updateOne: { filter: { _id: m._id }, update: { $set: kycFlags(m) } } });
    if (ops.length >= 200) { await Member.collection.bulkWrite(ops, { ordered: false }); flagged += ops.length; ops = []; }
  }
  if (ops.length) { await Member.collection.bulkWrite(ops, { ordered: false }); flagged += ops.length; }
  if (flagged) console.log(`Set the document review flags of ${flagged} member(s)`);

  // Members registered before KYC approval existed: record which documents they have.
  // (Streamed one by one with only the photo fields, and written only when a document is found: thousands of members must not be
  // loaded into memory at start-up, and members without any document are left as they are.)
  const photoFields = ['memberPhoto', 'signaturePhoto', 'aadhaarPhoto', 'panPhoto'];
  const personFields = ['photo', 'signature', 'aadhaarPhoto', 'panPhoto'];
  const projection = { _id: 1 };
  photoFields.forEach((k) => { projection[k] = 1; });
  ['guarantor', 'nominee'].forEach((w) => personFields.forEach((f) => { projection[`${w}.${f}`] = 1; }));
  const cursor = Member.collection.find({ $or: [{ kycKeys: { $exists: false } }, { kycKeys: { $size: 0 } }] }, { projection }).batchSize(50);
  let indexed = 0;
  for await (const m of cursor) {
    const keys = [
      ...photoFields.filter((k) => m[k]),
      ...['guarantor', 'nominee'].flatMap((w) => personFields.filter((f) => m[w]?.[f]).map((f) => `${w}.${f}`)),
    ];
    if (keys.length) {
      // eslint-disable-next-line no-await-in-loop
      await Member.collection.updateOne({ _id: m._id }, { $set: { kycKeys: keys } });
      indexed += 1;
    }
  }
  if (indexed) console.log(`Indexed KYC documents of ${indexed} member(s)`);

  // Prune any dummy/placeholder or un-uploaded photo keys so Dashboard/KYC Pending counts never show empty KYCs
  const cleanCursor = Member.collection.find(
    { isDeleted: false, $or: [{ kycPending: true }, { 'kycKeys.0': { $exists: true } }] },
    {
      projection: {
        kycKeys: 1, kycDocs: 1, kycPending: 1, kycRejected: 1, 'nominee.sameAsGuarantor': 1,
        memberPhoto: 1, signaturePhoto: 1, aadhaarPhoto: 1, aadhaarBackPhoto: 1, panPhoto: 1, voterPhoto: 1, passbookPhoto: 1,
        'guarantor.photo': 1, 'guarantor.signature': 1, 'guarantor.aadhaarPhoto': 1, 'guarantor.aadhaarBackPhoto': 1, 'guarantor.panPhoto': 1, 'guarantor.voterPhoto': 1, 'guarantor.jointPhoto': 1,
        'nominee.photo': 1, 'nominee.signature': 1, 'nominee.aadhaarPhoto': 1, 'nominee.aadhaarBackPhoto': 1, 'nominee.panPhoto': 1, 'nominee.voterPhoto': 1,
      },
    },
  ).batchSize(50);
  const pathVal = (o, k) => k.split('.').reduce((a, p) => (a ? a[p] : undefined), o);
  const isReal = (v) => typeof v === 'string' && v.trim().length > 180;
  let cleanedKyc = 0;
  for await (const m of cleanCursor) {
    const sameNom = Boolean(m.nominee?.sameAsGuarantor);
    const keepKey = (k) => !(sameNom && k.startsWith('nominee.')) && isReal(pathVal(m, k));
    const nextKeys = (m.kycKeys || []).filter(keepKey);
    const nextDocs = (m.kycDocs || []).filter((d) => keepKey(d.key));
    const flags = kycFlags({ kycKeys: nextKeys, kycDocs: nextDocs, nominee: m.nominee });
    if (
      nextKeys.length !== (m.kycKeys || []).length ||
      nextDocs.length !== (m.kycDocs || []).length ||
      Boolean(m.kycPending) !== flags.kycPending ||
      Boolean(m.kycRejected) !== flags.kycRejected
    ) {
      // eslint-disable-next-line no-await-in-loop
      await Member.collection.updateOne(
        { _id: m._id },
        { $set: { kycKeys: nextKeys, kycDocs: nextDocs, kycPending: flags.kycPending, kycRejected: flags.kycRejected } },
      );
      cleanedKyc += 1;
    }
  }
  if (cleanedKyc) console.log(`Cleaned un-uploaded KYC flags on ${cleanedKyc} member(s)`);

  // Ensure default supervisor dummy credentials are ready
  await ensureSupervisorSeed();

  // Ensure default member dummy credentials are ready
  await ensureMemberSeed();
}

connectDB()
  .then(migrate)
  .then(() => app.listen(port, () => {
    console.log(`API running on http://localhost:${port}`);
    // loans whose every installment is paid close by themselves (auto settle): once after the start, then every few hours
    const settleAuto = () => autoSettleAll().then((n) => n && console.log(`Auto settled ${n} fully paid loan(s)`)).catch((err) => console.error('auto settle failed', err.message));
    setTimeout(settleAuto, 2 * 60 * 1000).unref();
    setInterval(settleAuto, 6 * 60 * 60 * 1000).unref();
    // attendance of employees with a staff login: present when they worked in the system that day (today and yesterday, so the late hours of a day count)
    const attend = async () => {
      const today = startOfToday();
      for (const d of [today, new Date(today.getTime() - 24 * 3600 * 1000)]) await autoAttendanceFor(d);
    };
    const runAttend = () => attend().catch((err) => console.error('auto attendance failed', err.message));
    setTimeout(runAttend, 3 * 60 * 1000).unref();
    setInterval(runAttend, 60 * 60 * 1000).unref();
  }))
  .catch((err) => {
    console.error('Failed to start:', err.message);
    process.exit(1);
  });

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import { HttpError } from './utils/http.js';
import authRoutes from './routes/authRoutes.js';
import adminMasterRoutes from './routes/adminMasterRoutes.js';
import stockRoutes from './routes/stockRoutes.js';
import loanPaymentRoutes from './routes/loanPaymentRoutes.js';
import emiRoutes from './routes/emiRoutes.js';
import settlementRoutes from './routes/settlementRoutes.js';
import savingsRoutes from './routes/savingsRoutes.js';
import cashbookRoutes from './routes/cashbookRoutes.js';
import groupRoutes from './routes/groupRoutes.js';
import commissionRoutes from './routes/commissionRoutes.js';
import groupTransferRoutes from './routes/groupTransferRoutes.js';
import productComplaintRoutes from './routes/productComplaintRoutes.js';
import memberRoutes from './routes/memberRoutes.js';
import loanRequisitionRoutes from './routes/loanRequisitionRoutes.js';
import civilCheckRoutes from './routes/civilCheckRoutes.js';
import accountsRoutes from './routes/accountsRoutes.js';
import dayCloseRoutes from './routes/dayCloseRoutes.js';
import reportRoutes from './routes/reportRoutes.js';
import appRoutes from './routes/appRoutes.js';
import hrRoutes from './routes/hrRoutes.js';
import hrExtraRoutes from './routes/hrExtraRoutes.js';
import superAdminRoutes from './routes/superAdminRoutes.js';
import dashboardRoutes from './routes/dashboardRoutes.js';
import bankAccountOptionsRoutes from './routes/bankAccountOptionsRoutes.js';
import verifyRoutes from './routes/verifyRoutes.js';
import translateRoutes from './routes/translateRoutes.js';
import employeeAppRoutes from './modules/employee/employeeAppRoutes.js';
import supervisorAppRoutes from './modules/supervisor/supervisorAppRoutes.js';
import memberAppRoutes from './modules/member/memberAppRoutes.js';

const app = express();

// Behind a proxy/load balancer (Render, Railway, Nginx…) so req.ip and secure cookies work.
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || 1);

// CLIENT_ORIGIN accepts one or more comma-separated origins (no trailing slash).
const allowedOrigins = (process.env.CLIENT_ORIGIN || '')
  .split(',')
  .map((o) => o.trim().replace(/\/$/, ''))
  .filter(Boolean);

app.use(helmet());
// big lists (the group EMI list is over 1 MB of JSON) travel compressed
app.use(compression());
app.use(
  cors({
    credentials: true,
    origin(origin, cb) {
      // No Origin header = same-origin or non-browser client (curl, health checks).
      if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
      return cb(null, false);
    },
  })
);
// 2mb: company stamp and signature are sent as small base64 images (each capped at ~300 KB).
app.use(express.json({ limit: '8mb' }));
app.use(cookieParser());

app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
app.use('/api/auth', authRoutes);
app.use('/api/admin-master', adminMasterRoutes);
app.use('/api', stockRoutes);
app.use('/api', loanPaymentRoutes);
app.use('/api', emiRoutes);
app.use('/api', settlementRoutes);
app.use('/api', savingsRoutes);
app.use('/api', cashbookRoutes);
app.use('/api', groupRoutes);
app.use('/api', commissionRoutes);
app.use('/api', groupTransferRoutes);
app.use('/api', productComplaintRoutes);
app.use('/api', memberRoutes);
app.use('/api', loanRequisitionRoutes);
app.use('/api', civilCheckRoutes);
app.use('/api', bankAccountOptionsRoutes);
app.use('/api', accountsRoutes);
app.use('/api', dayCloseRoutes);
app.use('/api', reportRoutes);
app.use('/api', appRoutes);
app.use('/api', hrRoutes);
app.use('/api', hrExtraRoutes);
app.use('/api', superAdminRoutes);
app.use('/api', dashboardRoutes);
app.use('/api', verifyRoutes);
app.use('/api/translate', translateRoutes);
app.use('/api/employee', employeeAppRoutes);
app.use('/api/employee-app', employeeAppRoutes);
app.use('/api/supervisor', supervisorAppRoutes);
app.use('/api/supervisor-app', supervisorAppRoutes);
app.use('/api/member', memberAppRoutes);
app.use('/api/member-app', memberAppRoutes);

app.use((_req, res) => res.status(404).json({ message: 'Not found' }));

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  if (err instanceof HttpError || (err.status && err.status < 500)) {
    return res.status(err.status || 500).json({ message: err.message, errors: err.errors });
  }
  if (err.type === 'entity.too.large') return res.status(413).json({ message: 'Request too large' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ message: 'Invalid JSON' });
  if (err.name === 'CastError') return res.status(404).json({ message: 'Not found' });
  console.error(err);
  res.status(500).json({ message: 'Internal server error' });
});

export default app;



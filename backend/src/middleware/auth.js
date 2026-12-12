import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { User } from '../models/User.js';
import { assertNotRejected } from '../services/dayOpen.js';
import { readAuthToken } from '../utils/authCookies.js';

// Which staff session to read. The app the request comes from goes first, so an admin session in the same
// browser does not answer the employee or supervisor app (and the other way round).
function staffSurfaceOrder(req) {
  const app = (req.originalUrl || req.url || '').split('?')[0].split('/')[2];
  if (app === 'employee' || app === 'employee-app') return ['employee', 'supervisor', 'admin'];
  if (app === 'supervisor' || app === 'supervisor-app') return ['supervisor', 'employee', 'admin'];
  return ['admin', 'employee', 'supervisor'];
}

export async function requireAuth(req, res, next) {
  try {
    const token = readAuthToken(req, staffSurfaceOrder(req));
    if (!token) return res.status(401).json({ message: 'Not authenticated' });
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const userId = decoded.id || decoded.userId;
    const iat = decoded.iat;
    if (!userId) return res.status(401).json({ message: 'Not authenticated' });
    // Rank carries the menu permissions, so load it with the user.
    const user = await User.findById(userId).populate('rank', 'name menuPermissions isActive');
    if (!user || !user.isActive) return res.status(401).json({ message: 'Not authenticated' });
    // A password change invalidates every session issued before it.
    if (user.passwordChangedAt && iat < Math.floor(user.passwordChangedAt.getTime() / 1000)) {
      return res.status(401).json({ message: 'Session expired. Please sign in again.' });
    }
    req.user = user;
    if (!req.user.employeeCode && decoded.employeeCode) {
      req.user.employeeCode = decoded.employeeCode;
    }
    if ((!req.user.branches || !req.user.branches.length) && decoded.branchId) {
      req.user.branches = [decoded.branchId];
    }
    if (!req.user.employeeCode) {
      try {
        const EmployeeModel = mongoose.models.Employee || mongoose.model('Employee');
        if (EmployeeModel) {
          const emp = await EmployeeModel.findOne({
            $or: [
              { user: user._id },
              ...(user.email ? [{ email: user.email.toLowerCase() }] : []),
              ...(user.mobile ? [{ mobile: user.mobile }] : []),
            ],
            isDeleted: false,
          }).select('employeeCode branch').lean();
          if (emp?.employeeCode) {
            req.user.employeeCode = emp.employeeCode;
            if ((!req.user.branches || !req.user.branches.length) && emp.branch) {
              req.user.branches = [emp.branch];
            }
          }
        }
      } catch {}
    }
  } catch {
    return res.status(401).json({ message: 'Not authenticated' });
  }
  // a branch whose denomination the admin rejected can only collect EMIs
  try {
    await assertNotRejected(req);
  } catch (err) {
    return res.status(err.status || 500).json({ message: err.message, errors: err.errors });
  }
  return next();
}

export const requireRole = (...roles) => (req, res, next) =>
  roles.includes(req.user.role) ? next() : res.status(403).json({ message: 'Forbidden' });

// Authenticate either Staff/Admin or Member
export async function requireStaffOrMemberAuth(req, res, next) {
  const token = readAuthToken(req, ['admin', 'employee', 'supervisor', 'member']);
  if (!token) return res.status(401).json({ message: 'Not authenticated' });

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (decoded && (decoded.role === 'member' || decoded.memberId || decoded.memberCode)) {
      const MemberModel = mongoose.models.Member || mongoose.model('Member');
      if (MemberModel) {
        const member = await MemberModel.findOne({
          $or: [
            ...(decoded.memberId ? [{ _id: decoded.memberId }] : []),
            ...(decoded.id ? [{ _id: decoded.id }] : []),
            ...(decoded.memberCode ? [{ code: decoded.memberCode }] : []),
          ],
          isDeleted: false,
        });
        if (member) {
          req.member = member;
          req.user = {
            role: 'member',
            _id: member._id,
            id: member._id,
            name: member.name,
            mobile: member.mobile,
            branch: member.branch,
          };
          return next();
        }
      }
    }
  } catch {}

  // Fallback to standard staff auth
  return requireAuth(req, res, next);
}

// Menu Permission on the API: admin roles always pass; everyone else needs the action (view / add / edit / delete)
// ticked for the menu in their rank.
export const requireMenu = (menu, action) => (req, res, next) => {
  if (['super_admin', 'admin'].includes(req.user.role)) return next();
  const perms = req.user.rank?.menuPermissions;
  const row = Array.isArray(perms) ? perms.find((p) => p.menu === menu) : null;
  if (row && row.view && row[action]) return next();
  return res.status(403).json({ message: `You do not have permission to ${action} here. Ask an admin to tick it under Menu Permission.` });
};

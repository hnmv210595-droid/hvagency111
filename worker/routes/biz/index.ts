import { Hono } from 'hono';
import { authMiddleware } from '../../middleware/auth';
import { bizMiddleware, type BizApp } from '../../lib/biz/context';
import { bizConfigRoutes } from './config';
import { bizCustomerRoutes } from './customers';
import { bizFinanceRoutes } from './finance';
import { bizCommissionRoutes } from './commissions';
import { bizAdsRoutes } from './ads';
import { bizDashboardRoutes } from './dashboard';
import { bizReportRoutes } from './reports';

/** /api/biz — module Kinh doanh & Hoa hồng. Every route: session auth + module RBAC (server-side). */
export const bizRoutes = new Hono<BizApp>();

bizRoutes.use('*', authMiddleware);
bizRoutes.use('*', bizMiddleware);

bizRoutes.route('/', bizConfigRoutes);
bizRoutes.route('/', bizCustomerRoutes);
bizRoutes.route('/', bizFinanceRoutes);
bizRoutes.route('/', bizCommissionRoutes);
bizRoutes.route('/', bizAdsRoutes);
bizRoutes.route('/', bizDashboardRoutes);
bizRoutes.route('/', bizReportRoutes);

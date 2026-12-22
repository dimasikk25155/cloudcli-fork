import express from 'express';

import { AppError, asyncHandler, createApiSuccessResponse } from '@/shared/utils.js';
import {
  dismissBillingItem,
  dismissRenewalItem,
  getBillingFeedSnapshot,
  muteBillingSender,
  unmuteBillingSender,
} from '@/modules/billing-feed/billing-feed.service.js';

const router = express.Router();

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    res.json(createApiSuccessResponse(getBillingFeedSnapshot()));
  }),
);

router.post(
  '/dismiss',
  asyncHandler(async (req, res) => {
    const id = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
    if (!id) {
      throw new AppError('id is required', { code: 'BILLING_ID_REQUIRED', statusCode: 400 });
    }
    dismissBillingItem(id);
    res.json(createApiSuccessResponse(getBillingFeedSnapshot()));
  }),
);

router.post(
  '/dismiss-renewal',
  asyncHandler(async (req, res) => {
    const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
    if (!key) {
      throw new AppError('key is required', { code: 'BILLING_RENEWAL_KEY_REQUIRED', statusCode: 400 });
    }
    dismissRenewalItem(key);
    res.json(createApiSuccessResponse(getBillingFeedSnapshot()));
  }),
);

router.post(
  '/mute',
  asyncHandler(async (req, res) => {
    const senderKey = typeof req.body?.senderKey === 'string' ? req.body.senderKey.trim() : '';
    if (!senderKey) {
      throw new AppError('senderKey is required', { code: 'BILLING_SENDER_REQUIRED', statusCode: 400 });
    }
    muteBillingSender(senderKey);
    res.json(createApiSuccessResponse(getBillingFeedSnapshot()));
  }),
);

router.post(
  '/unmute',
  asyncHandler(async (req, res) => {
    const senderKey = typeof req.body?.senderKey === 'string' ? req.body.senderKey.trim() : '';
    if (!senderKey) {
      throw new AppError('senderKey is required', { code: 'BILLING_SENDER_REQUIRED', statusCode: 400 });
    }
    unmuteBillingSender(senderKey);
    res.json(createApiSuccessResponse(getBillingFeedSnapshot()));
  }),
);

export default router;

// Public catalogue API (Zuul forwards /api/catalog/** to this service).
const router = require('express').Router();
const rateLimit = require('express-rate-limit');
const { z } = require('zod');
const { asyncHandler } = require('../utils/errors');
const catalog = require('../services/catalog.service');

const limiter = rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false });
const searchQuery = z.object({
  q: z.string().trim().min(1).max(80),
  page: z.coerce.number().int().min(1).max(100).default(1)
});

router.get('/search', limiter, asyncHandler(async (req, res) => {
  const { q, page } = searchQuery.parse(req.query);
  res.json(await catalog.search(q, page));
}));

module.exports = router;

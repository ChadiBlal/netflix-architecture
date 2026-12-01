const { tx } = require('../db');
const config = require('../config');
const { HttpError } = require('../utils/errors');
const users = require('../repositories/users.repo');
const profiles = require('../repositories/profiles.repo');

const list = (userId) => profiles.listByUser(userId);

// Translates PostgreSQL constraint / trigger errors into API errors.
function mapDbError(err) {
  if (err.code === '23505') throw new HttpError(409, 'You already have a profile with this name', 'profile_name_taken');
  if (err.code === 'P0001' && /PROFILE_LIMIT_REACHED/.test(err.message)) {
    throw new HttpError(409, `A maximum of ${config.maxProfiles} profiles is allowed`, 'profile_limit');
  }
  if (err.code === '23514') throw new HttpError(400, 'Invalid profile data', 'invalid_profile');
  throw err;
}

async function create(userId, body) {
  return tx(async (c) => {
    await users.lockById(userId, c); // serialise so the limit can't be raced
    if ((await profiles.countByUser(userId, c)) >= config.maxProfiles) {
      throw new HttpError(409, `A maximum of ${config.maxProfiles} profiles is allowed`, 'profile_limit');
    }
    return profiles.insert(userId, body, c);
  }).catch(mapDbError);
}

async function update(userId, id, body) {
  const p = await profiles.update(userId, id, body).catch(mapDbError);
  if (!p) throw new HttpError(404, 'Profile not found', 'not_found');
  return p;
}

async function remove(userId, id) {
  await tx(async (c) => {
    await users.lockById(userId, c);
    if ((await profiles.countByUser(userId, c)) <= 1) {
      throw new HttpError(409, 'You cannot delete your last profile', 'last_profile');
    }
    if (!(await profiles.remove(userId, id, c))) throw new HttpError(404, 'Profile not found', 'not_found');
  });
}

module.exports = { list, create, update, remove };

import { handleHealth } from '../deploy/proxy-core.mjs';

export const config = { runtime: 'edge' };

export default async function handler() {
  return handleHealth(process.env);
}

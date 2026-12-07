import { handleChat } from '../deploy/proxy-core.mjs';

export const config = { runtime: 'edge' };

export default async function handler(request) {
  return handleChat(request, process.env);
}

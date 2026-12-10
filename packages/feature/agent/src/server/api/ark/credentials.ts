/**
 * /api/ark/credentials — read/write the Volcengine Ark Coding Plan API key.
 * Behaviour lives in ../engineCredentials (shared with DeepSeek, Kimi and GLM).
 */
import { arkApiKey } from '../../engines/credentials';
import { makeCredentialsRoutes } from '../engineCredentials';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const { GET, PUT } = makeCredentialsRoutes(arkApiKey);

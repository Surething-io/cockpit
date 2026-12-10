/**
 * /api/bailian/credentials — read/write the Alibaba Cloud Bailian Token Plan API key.
 * Behaviour lives in ../engineCredentials (shared with the other API-key engines).
 */
import { bailianApiKey } from '../../engines/credentials';
import { makeCredentialsRoutes } from '../engineCredentials';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const { GET, PUT } = makeCredentialsRoutes(bailianApiKey);

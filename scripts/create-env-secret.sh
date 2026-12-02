#!/bin/sh
# Creates/updates the truemed-capture-admin/env secret in AWS Secrets Manager from
# the local .env, mirroring the truemedit-prod/backend/env pattern.
# Run from the repo root:  sh scripts/create-env-secret.sh
#
# Only the keys listed in ALLOWED_KEYS are exported — never the file whole.
set -e
cd "$(dirname "$0")/.."

ALLOWED_KEYS="
APP_URL
CAPTURE_URL
SUPABASE_URL
SUPABASE_SERVICE_ROLE_KEY
SUPABASE_ANON_KEY
SUPABASE_MAX_CONNECTIONS
MFA_REQUIRED
MFA_ENROLLMENT_DEADLINE
"

# The secret is replaced whole, so carry over the keys set only in the console:
# TRUSTED_PROXY (ECS behind the ALB — see .env.example) and the two origins.
CURRENT=$(aws secretsmanager get-secret-value --secret-id truemed-capture-admin/env \
  --profile truemed --region us-east-2 --query SecretString --output text 2>/dev/null || echo '{}')

JSON=$(ALLOWED_KEYS="$ALLOWED_KEYS" CURRENT="$CURRENT" python3 -c "
import json, os
allowed = set(os.environ['ALLOWED_KEYS'].split())
cur = json.loads(os.environ['CURRENT'])
env = {k: cur[k] for k in ['TRUSTED_PROXY', 'APP_URL', 'CAPTURE_URL'] if k in cur}
for line in open('.env'):
    line = line.strip()
    if not line or line.startswith('#') or '=' not in line: continue
    k, v = line.split('=', 1)
    k = k.strip()
    if k not in allowed: continue
    if k in ('APP_URL', 'CAPTURE_URL') and 'localhost' in v: continue  # a dev .env must not point prod at localhost
    v = v.strip().strip('\"').strip(\"'\")
    if v: env[k] = v
print(json.dumps(env))
print('keys:', ' '.join(sorted(env)), file=__import__('sys').stderr)
")
aws secretsmanager create-secret --name truemed-capture-admin/env \
  --description "Full environment for the truemed-capture-admin ECS service" \
  --secret-string "$JSON" --profile truemed --region us-east-2 \
  --query ARN --output text 2>/dev/null || \
aws secretsmanager put-secret-value --secret-id truemed-capture-admin/env \
  --secret-string "$JSON" --profile truemed --region us-east-2 \
  --query ARN --output text

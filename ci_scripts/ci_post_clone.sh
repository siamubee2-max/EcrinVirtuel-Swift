#!/bin/sh
# Xcode Cloud: recreate Secrets.xcconfig (gitignored) from the workflow's secret
# environment variables. Set them in App Store Connect > Xcode Cloud > workflow >
# Environment > Environment Variables, each marked "Secret":
#   SUPABASE_URL        https://<project>.supabase.co
#   SUPABASE_ANON_KEY
#   REVENUECAT_IOS_KEY
set -eu

for name in SUPABASE_URL SUPABASE_ANON_KEY REVENUECAT_IOS_KEY; do
    eval "value=\${$name:-}"
    if [ -z "$value" ]; then
        echo "error: $name is not set in the Xcode Cloud workflow environment" >&2
        exit 1
    fi
done

# In an xcconfig, "//" starts a comment: write https:/$()/... instead.
escaped_url=$(printf '%s' "$SUPABASE_URL" | sed 's#://#:/$()/#')

cat > "$CI_PRIMARY_REPOSITORY_PATH/Secrets.xcconfig" <<XCCONFIG
SUPABASE_URL = $escaped_url
SUPABASE_ANON_KEY = $SUPABASE_ANON_KEY
REVENUECAT_IOS_KEY = $REVENUECAT_IOS_KEY
XCCONFIG

echo "Secrets.xcconfig written"

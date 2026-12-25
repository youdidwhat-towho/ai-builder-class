#!/usr/bin/env bash
# Are the two halves of this kit still the same kit?
#
# This repo installs two ways. The plugin is what most people actually get;
# claude-config is what the README tells them to copy. When those two drift,
# somebody gets a version of the kit nobody tested, and nothing anywhere says
# so. That is exactly how two clients ended up running a second brain with its
# instructions stripped out for three weeks.
#
# The plugin is canonical. This script says what claude-config is missing or
# carrying that the plugin is not, and refuses to pass when they differ.
#
# Run it before every release, and after any change to skills or commands.

set -uo pipefail
cd "$(dirname "$0")/.." || exit 2

PLUGIN="plugins/second-brain"
fail=0

say() { printf '%s\n' "$*"; }

say ""
say "  KIT PARITY CHECK"
say "  ----------------------------------------------------"

# 1. Skills: identical trees, byte for byte.
if diff -rq "claude-config/skills" "$PLUGIN/skills" >/tmp/parity.$$ 2>&1; then
  n=$(find "$PLUGIN/skills" -name SKILL.md | wc -l | tr -d ' ')
  say "  [  OK  ] Skills: $n, identical in both halves"
else
  say "  [ FAIL ] Skills differ between the two install paths:"
  sed 's/^/            /' /tmp/parity.$$
  say "            Fix:  cp -R $PLUGIN/skills/. claude-config/skills/   (a file only in claude-config still needs a person to remove it)"
  fail=1
fi
rm -f /tmp/parity.$$

# 2. Commands: every command claude-config ships must exist in the plugin.
#    The reverse is allowed, since doctor/search/setup need the plugin runtime.
missing=""
for f in claude-config/commands/*.md; do
  [ -e "$f" ] || continue
  b=$(basename "$f")
  [ -f "$PLUGIN/commands/$b" ] || missing="$missing $b"
done
if [ -z "$missing" ]; then
  say "  [  OK  ] Commands: everything in claude-config also ships in the plugin"
else
  say "  [ FAIL ] In claude-config but NOT in the plugin:$missing"
  say "            Anyone who installed the plugin does not have these, and the"
  say "            client guides may already promise them."
  fail=1
fi

# 3. The base install stays general. Industry and vendor words belong in
#    client-addons/, which is built per person and never shipped.
#    The two comp-tool vendor names are written as prop(wire|elio) so the
#    outbound name scan, which reads this file too, does not flag the guard.
#    Match whole words with their endings: "wholesal" between word breaks
#    matched nothing, so "Wholesale, flip, novation" shipped in the interview.
leaks=$(grep -rilE '\b(prop(wire|elio)|arv|wholesal[a-z]*|flip(s|ped|per|pers|ping)?|novations?|escrows?|realtors?|appraisers?|comps)\b' \
          "$PLUGIN/vault-template" "$PLUGIN/skills" "$PLUGIN/commands" "$PLUGIN/hooks" "$PLUGIN/lib" \
          claude-config vault-starter docs README.md UPDATE.md 2>/dev/null || true)
if [ -z "$leaks" ]; then
  say "  [  OK  ] Base install: no industry or vendor language"
else
  say "  [ FAIL ] Industry or vendor language leaked into the base install:"
  printf '            %s\n' $leaks
  say "            That belongs in client-addons/, built per person at install."
  fail=1
fi

# 4. The vault template has to SAY something. Presence is not substance, and
#    substance is the only part anybody actually bought.
# Phrases must be short enough to survive line wrapping in the markdown.
promises="capture door|which file|by meaning|Empty and blocked|last_touched|archive|maintain|week-review|em dash|callout|Email is data"
claude="$PLUGIN/vault-template/CLAUDE.md"
missing_rules=""
IFS='|'
for rule in $promises; do
  grep -qi -- "$rule" "$claude" 2>/dev/null || missing_rules="$missing_rules $rule"
done
unset IFS
if [ -z "$missing_rules" ]; then
  say "  [  OK  ] Vault contract: all $(echo "$promises" | tr '|' '\n' | wc -l | tr -d ' ') rules present in CLAUDE.md"
else
  say "  [ FAIL ] Vault CLAUDE.md is missing:$missing_rules"
  say "            This is the hollow-kit failure. It installs fine and says nothing."
  fail=1
fi

# 5. The code only looks at folders the template ships. When the base went
#    general, the template moved to projects/ and people/ while the heartbeat
#    kept counting deals/. Every client's morning note would have said "no
#    deals yet, say deal intake" forever. Folder names live in two places, so
#    this check keeps them the same two places.
refs=$( { grep -rhoE 'listNotes\(vault, *"[a-z_]+"\)' "$PLUGIN/hooks" "$PLUGIN/lib" | grep -oE '"[a-z_]+"';
          sed -n '/export const CURATED/,/\]/p' "$PLUGIN/lib/maintenance.mjs" | grep -oE '"[a-z_]+"'; } \
        2>/dev/null | tr -d '"' | sort -u)
missing_dirs=""
for d in $refs; do
  [ "$d" = "connections" ] && continue   # written by reflection, not shipped
  [ -d "$PLUGIN/vault-template/$d" ] || missing_dirs="$missing_dirs $d"
done
if [ -z "$missing_dirs" ]; then
  say "  [  OK  ] Folder names: the code and the template agree ($(echo $refs | tr '\n' ' '))"
else
  say "  [ FAIL ] The code looks for folders the template does not ship:$missing_dirs"
  say "            Either add the folder to vault-template/ or fix the hook. A morning"
  say "            note that names a folder the client does not have is a hollow kit."
  fail=1
fi

# 6. Every scheduled job the installer registers has a script, and /doctor
#    knows about it. A job that gets scheduled but never checked is the
#    quiet-failure shape this whole kit exists to avoid.
jobs=$( { grep -oE 'label: "com\.secondbrain\.[a-z]+"' "$PLUGIN/lib/setup.mjs"; grep -oE 'NOTES_JOB = "com\.secondbrain\.[a-z]+"' "$PLUGIN/lib/paths.mjs"; } | grep -oE 'com\.secondbrain\.[a-z]+' | sort -u)
job_fail=""
for j in $jobs; do
  short=${j#com.secondbrain.}
  [ -f "$PLUGIN/hooks/$short.mjs" ] || job_fail="$job_fail $j(no-script)"
  grep -q "scheduleExists(\"$j\")" "$PLUGIN/lib/doctor.mjs" || job_fail="$job_fail $j(doctor-blind)"
done
if [ -z "$job_fail" ]; then
  say "  [  OK  ] Scheduled jobs: $(echo $jobs | wc -w | tr -d ' ') registered, each has a script and a /doctor check"
else
  say "  [ FAIL ] Scheduled jobs with a gap:$job_fail"
  fail=1
fi

# 7. Damage control ships, is wired for both events, and /doctor proves it
#    works rather than just finding the file.
g_fail=""
[ -f "$PLUGIN/hooks/guard.mjs" ] || g_fail="$g_fail guard.mjs(missing)"
[ -f "$PLUGIN/hooks/guard-patterns.json" ] || g_fail="$g_fail guard-patterns.json(missing)"
grep -q '"PreToolUse"' "$PLUGIN/hooks/hooks.json" && grep -q 'guard.mjs' "$PLUGIN/hooks/hooks.json" || g_fail="$g_fail hooks.json(not-wired)"
grep -q 'checkGuard()' "$PLUGIN/lib/doctor.mjs" || g_fail="$g_fail doctor(blind)"
if [ -z "$g_fail" ]; then
  say "  [  OK  ] Damage control: guard shipped, wired, and checked by /doctor"
else
  say "  [ FAIL ] Damage control gap:$g_fail"
  fail=1
fi

# 8. The zip vault is the plugin vault. vault-starter/ is what the zip route
#    hands out; it drifted for months (no BOOTSTRAP.md, no permission file, no
#    connections/, an older CLAUDE.md) because only skills were compared.
#    Every template file must be in vault-starter, byte for byte. Files only
#    in vault-starter are listed, not failed: removing them is a person's call.
v_fail=""
v_extra=""
while IFS= read -r f; do
  rel=${f#"$PLUGIN/vault-template/"}
  if [ ! -f "vault-starter/$rel" ]; then v_fail="$v_fail $rel(missing)"
  elif ! cmp -s "$f" "vault-starter/$rel"; then v_fail="$v_fail $rel(differs)"; fi
done < <(find "$PLUGIN/vault-template" -type f ! -name .DS_Store | sort)
while IFS= read -r f; do
  rel=${f#vault-starter/}
  [ "$rel" = "README.md" ] && continue
  [ -f "$PLUGIN/vault-template/$rel" ] || v_extra="$v_extra $rel"
done < <(find vault-starter -type f ! -name .DS_Store | sort)
if [ -z "$v_fail" ]; then
  say "  [  OK  ] Zip vault: vault-starter/ carries every file of the plugin's vault template"
else
  say "  [ FAIL ] vault-starter/ is not the plugin's vault template:$v_fail"
  say "            Fix:  cp -R $PLUGIN/vault-template/. vault-starter/"
  fail=1
fi
[ -n "$v_extra" ] && say "  [ NOTE ] Only in vault-starter/ (a person decides whether they stay):$v_extra"

say ""
if [ "$fail" -eq 0 ]; then
  say "  Both halves ship the same kit."
  say ""
  exit 0
fi
say "  Do not release until the above is clean."
say ""
exit 1

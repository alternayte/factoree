#!/usr/bin/env bash
# A released migration never changes: an install has applied it already, so an edit reaches no
# database. Each schema change is a new directory in prisma/migrations.
# The script compares each file under prisma/migrations of the latest release tag with the
# working tree. With no release tag yet, nothing is released, so it passes (DI-15.06).
#
# A migration that is not in the latest release tag only expands the schema
# (docs/specs/migration-expand-contract.md, DI-21.243 to DI-21.246). The Helm migrate Job runs
# before the pods of the previous release stop, so those pods run on the new schema. An unreleased
# DROP COLUMN, DROP TABLE, DROP TYPE, RENAME COLUMN, RENAME TO, ALTER TYPE ... RENAME VALUE or
# SET NOT NULL needs a contract marker in the same file, and the release that the marker names
# must prove it in its prisma/schema.prisma:
#   -- contract: <Table>.<column> unused since vX.Y.Z   a drop or a rename of a column
#   -- contract: <Table> unused since vX.Y.Z            a drop or a rename of a table or a type
#   -- contract: <Type>.<value> unused since vX.Y.Z     a rename of an enum value
#   -- contract: <Table>.<column> written since vX.Y.Z  SET NOT NULL
# An unreleased ADD COLUMN ... NOT NULL needs a DEFAULT. ALTER INDEX ... RENAME TO passes.
set -euo pipefail
cd "$(dirname "$0")/.."
if ! tag=$(git describe --tags --abbrev=0 --match 'v[0-9]*.[0-9]*.[0-9]*' 2>/dev/null); then
  echo "checks/migrations.sh: no release tag found, so no migration is released. Pass."
  echo "checks/migrations.sh: in CI, fetch the tags first (actions/checkout with fetch-depth: 0)."
  exit 0
fi
bad=0
while read -r file; do
  if [ ! -f "$file" ]; then
    echo "checks/migrations.sh: $file is in release $tag and must not be deleted" >&2
    bad=1
  elif ! git diff --quiet "$tag" -- "$file"; then
    echo "checks/migrations.sh: $file differs from release $tag. Add a new migration instead." >&2
    bad=1
  fi
done < <(git ls-tree -r --name-only "$tag" -- prisma/migrations)
if [ "$bad" -eq 0 ]; then
  echo "checks/migrations.sh: every migration of $tag is unchanged."
fi

# Reads one migration file. Prints one tab-separated record per finding:
#   need <line> <unused|written> <target> <statement>   a statement that needs a contract marker
#   fail <line> <statement> <reason>                     a statement that no marker allows
#   marker <line> <target> <unused|written> <tag>        a contract marker
#   badmarker <line> <comment>                           a contract comment of the wrong form
# Comments and string literals are skipped. A dollar quote is read as SQL, so a statement in a
# DO block is checked too (DI-21.244). An unquoted name folds to lower case, as PostgreSQL does.
read_migration() {
  awk '
    function emit(text, quoted, line) {
      nt++; tok[nt] = text; tline[nt] = line
      if (quoted) { tu[nt] = ""; traw[nt] = "\"" text "\"" }
      else if (text ~ /^[A-Za-z_]/) { tu[nt] = toupper(text); tok[nt] = tolower(text); traw[nt] = text }
      else { tu[nt] = text; traw[nt] = text }
    }
    function kw(k, word) { return k <= nt && tu[k] == word }
    # Reads a possibly qualified name at token k. Sets NAME to its last part and returns the
    # index after it.
    function readname(k) {
      NAME = tok[k]; k++
      while (k < nt && tok[k] == "." ) { NAME = tok[k + 1]; k += 2 }
      return k
    }
    function text(a, b,    s, k) {
      s = ""
      for (k = a; k <= b; k++) {
        if (s != "" && traw[k] != "," && traw[k] != ")" && traw[k] != "." && prev != "(" && prev != ".") s = s " "
        s = s traw[k]; prev = traw[k]
      }
      prev = ""
      return s
    }
    function need(line, kind, target, stmt) {
      printf "need\t%d\t%s\t%s\t%s\n", line, kind, target, stmt
    }
    function action(a, b, table, head,    k, col, i, depth, notnull, hasdefault, stmt) {
      stmt = head " " text(a, b)
      if (tu[a] == "DROP") {
        if (kw(a + 1, "CONSTRAINT")) return
        k = a + 1
        if (kw(k, "COLUMN")) k++
        if (kw(k, "IF") && kw(k + 1, "EXISTS")) k += 2
        need(tline[a], "unused", table "." tok[k], stmt)
      } else if (tu[a] == "RENAME") {
        if (kw(a + 1, "TO")) { need(tline[a], "unused", table, stmt); return }
        if (kw(a + 1, "CONSTRAINT")) return
        k = a + 1
        if (kw(k, "COLUMN")) k++
        need(tline[a], "unused", table "." tok[k], stmt)
      } else if (tu[a] == "ALTER") {
        k = a + 1
        if (kw(k, "COLUMN")) k++
        col = tok[k]
        for (i = k + 1; i + 2 <= b; i++)
          if (tu[i] == "SET" && tu[i + 1] == "NOT" && tu[i + 2] == "NULL")
            need(tline[a], "written", table "." col, stmt)
      } else if (tu[a] == "ADD") {
        k = a + 1
        if (tu[k] == "CONSTRAINT" || tu[k] == "PRIMARY" || tu[k] == "UNIQUE" || tu[k] == "FOREIGN" || tu[k] == "CHECK" || tu[k] == "EXCLUDE") return
        depth = 0; notnull = 0; hasdefault = 0
        for (i = k; i <= b; i++) {
          if (tok[i] == "(") depth++
          else if (tok[i] == ")") depth--
          else if (depth == 0 && tu[i] == "NOT" && i < b && tu[i + 1] == "NULL") notnull = 1
          else if (depth == 0 && tu[i] == "DEFAULT") hasdefault = 1
        }
        if (notnull && !hasdefault)
          printf "fail\t%d\t%s\t%s\n", tline[a], stmt, "an insert of the previous release names no value for the new column"
      }
    }
    function statement(    k, a, depth, table, head, r, s, value) {
      if (nt == 0) return
      # A statement in a DO block follows BEGIN, THEN or ELSE. It starts at its first ALTER or
      # DROP of a schema object.
      for (s = 1; s < nt; s++)
        if ((tu[s] == "ALTER" || tu[s] == "DROP") && tu[s + 1] ~ /^(TABLE|TYPE|INDEX|SEQUENCE|VIEW|MATERIALIZED)$/) break
      if (s > 1 && s < nt) {
        for (k = s; k <= nt; k++) { tok[k - s + 1] = tok[k]; tu[k - s + 1] = tu[k]; traw[k - s + 1] = traw[k]; tline[k - s + 1] = tline[k] }
        nt = nt - s + 1
      }
      if (kw(1, "ALTER") && kw(2, "TABLE")) {
        k = 3
        if (kw(k, "IF") && kw(k + 1, "EXISTS")) k += 2
        if (kw(k, "ONLY")) k++
        k = readname(k)
        table = NAME
        head = text(1, k - 1)
        if (tok[k] == "*") k++
        a = k; depth = 0
        for (; k <= nt; k++) {
          if (tok[k] == "(") depth++
          else if (tok[k] == ")") depth--
          else if (tok[k] == "," && depth == 0) { if (k > a) action(a, k - 1, table, head); a = k + 1 }
        }
        if (nt >= a) action(a, nt, table, head)
      } else if (kw(1, "DROP") && (kw(2, "TABLE") || kw(2, "TYPE"))) {
        k = 3
        if (kw(k, "IF") && kw(k + 1, "EXISTS")) k += 2
        while (k <= nt) {
          k = readname(k)
          need(tline[1], "unused", NAME, text(1, nt))
          if (tok[k] != ",") break
          k++
        }
      } else if (kw(1, "ALTER") && kw(2, "TYPE") && (r = readname(3)) && kw(r, "RENAME") && kw(r + 1, "VALUE")) {
        # ALTER TYPE <name> RENAME VALUE <old> TO <new>: the old pods read and write the old value.
        value = tok[r + 2]; gsub(/^'\''|'\''$/, "", value)
        need(tline[1], "unused", NAME "." value, text(1, nt))
      } else if (kw(1, "ALTER") && !kw(2, "INDEX")) {
        # ALTER TYPE, SEQUENCE, VIEW or MATERIALIZED VIEW ... <name> RENAME TO
        for (r = 3; r < nt; r++)
          if (tu[r] == "RENAME" && tu[r + 1] == "TO") need(tline[1], "unused", tok[r - 1], text(1, nt))
      }
      nt = 0
    }
    function comment(c, line,    n, f, k) {
      if (c !~ /^[ \t]*contract:/) return
      sub(/^[ \t]*contract:/, "", c)
      n = split(c, f, /[ \t]+/)
      if (f[1] == "") { for (k = 1; k < n; k++) f[k] = f[k + 1]; n-- }
      if (n == 4 && f[3] == "since" && f[4] ~ /^v[0-9]+\.[0-9]+\.[0-9]+$/ &&
          ((f[2] == "unused" && f[1] ~ /^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)?$/) ||
           (f[2] == "written" && f[1] ~ /^[A-Za-z0-9_]+\.[A-Za-z0-9_]+$/)))
        printf "marker\t%d\t%s\t%s\t%s\n", line, f[1], f[2], f[4]
      else
        printf "badmarker\t%d\t--%s\n", line, "contract:" c
    }
    {
      line = $0; n = length(line); i = 1
      while (i <= n) {
        c = substr(line, i, 1)
        if (bc) { if (substr(line, i, 2) == "*/") { bc = 0; i += 2 } else i++; continue }
        if (sq) {
          sbuf = sbuf c
          if (c == "'\''") {
            if (substr(line, i + 1, 1) == "'\''") { sbuf = sbuf c; i += 2; continue }
            sq = 0; emit(sbuf, 0, sline)
          }
          i++; continue
        }
        if (substr(line, i, 2) == "--") { comment(substr(line, i + 2), NR); break }
        if (substr(line, i, 2) == "/*") { bc = 1; i += 2; continue }
        if (c == "'\''") { sq = 1; sbuf = c; sline = NR; i++; continue }
        if (c == "\"") {
          j = i + 1; name = ""
          while (j <= n) {
            d = substr(line, j, 1)
            if (d == "\"") { if (substr(line, j + 1, 1) == "\"") { name = name d; j += 2; continue } break }
            name = name d; j++
          }
          emit(name, 1, NR); i = j + 1; continue
        }
        if (c == "$" && match(substr(line, i), /^\$[A-Za-z_]*\$/)) { i += RLENGTH; continue }
        if (c ~ /[A-Za-z0-9_$]/) {
          j = i
          while (j <= n && substr(line, j, 1) ~ /[A-Za-z0-9_$]/) j++
          emit(substr(line, i, j - i), 0, NR); i = j; continue
        }
        if (c ~ /[ \t\r]/) { i++; continue }
        if (c == ";") { statement(); i++; continue }
        emit(c, 0, NR); i++
      }
      if (sq) sbuf = sbuf "\n"
    }
    END { statement() }
  ' "$1"
}

# Reads a prisma/schema.prisma on stdin. Prints, with @@map and @map applied (DI-21.245):
#   model <sql table> <ignored 0|1>
#   enum <sql type>
#   field <sql table> <sql column> <required 0|1> <ignored 0|1>
#   value <sql type> <sql value>
# A relation field has no column, so it prints no field record.
read_schema() {
  awk '
    {
      sub(/\/\/.*/, "")
      if (!inblock && match($0, /^[ \t]*(model|view|enum)[ \t]+[A-Za-z0-9_]+[ \t]*\{/)) {
        inblock = 1; nb++; bkind[nb] = $1; bname[nb] = $2; sub(/\{.*/, "", bname[nb])
        bsql[nb] = bname[nb]; bignored[nb] = 0
        isblock[bname[nb]] = (bkind[nb] == "enum") ? "enum" : "model"
        next
      }
      if (!inblock) next
      if ($0 ~ /^[ \t]*\}/) { inblock = 0; next }
      if ($1 ~ /^@@map\(/) { s = $0; sub(/.*@@map\([ \t]*"/, "", s); sub(/".*/, "", s); bsql[nb] = s; next }
      if ($1 ~ /^@@ignore/) { bignored[nb] = 1; next }
      if (bkind[nb] == "enum" && NF >= 1 && $1 !~ /^@/) {
        nv++; vblock[nv] = nb; vsql[nv] = $1
        if (match($0, /@map\([ \t]*"[^"]*"/)) { s = substr($0, RSTART, RLENGTH); sub(/^@map\([ \t]*"/, "", s); sub(/"$/, "", s); vsql[nv] = s }
        next
      }
      if ($1 ~ /^@@/ || NF < 2 || bkind[nb] == "enum") next
      nf++; fblock[nf] = nb; fname[nf] = $1; ftype[nf] = $2
      fsql[nf] = $1
      if (match($0, /@map\([ \t]*"[^"]*"/)) { s = substr($0, RSTART, RLENGTH); sub(/^@map\([ \t]*"/, "", s); sub(/"$/, "", s); fsql[nf] = s }
      fignored[nf] = ($0 ~ /@ignore([^A-Za-z0-9_]|$)/) ? 1 : 0
    }
    END {
      for (b = 1; b <= nb; b++) {
        if (bkind[b] == "enum") printf "enum\t%s\n", bsql[b]
        else printf "model\t%s\t%d\n", bsql[b], bignored[b]
      }
      for (v = 1; v <= nv; v++) printf "value\t%s\t%s\n", bsql[vblock[v]], vsql[v]
      for (f = 1; f <= nf; f++) {
        base = ftype[f]; sub(/[?]$/, "", base); sub(/\[\]$/, "", base)
        if (isblock[base] == "model") continue
        required = (ftype[f] ~ /[?]$/ || ftype[f] ~ /\[\]$/) ? 0 : 1
        printf "field\t%s\t%s\t%d\t%d\n", bsql[fblock[f]], fsql[f], required, fignored[f]
      }
    }
  '
}

# Proves one marker claim at one release tag. Prints the reason and returns 1 when it does not hold.
prove() {
  local release="$1" target="$2" kind="$3" schema table column row
  if ! schema=$(git show "$release:prisma/schema.prisma" 2>/dev/null | read_schema); then
    echo "release $release has no prisma/schema.prisma"
    return 1
  fi
  table="${target%%.*}"
  column=""
  [ "$table" != "$target" ] && column="${target#*.}"
  row=$(printf '%s\n' "$schema" | awk -F'\t' -v t="$table" '$1 == "model" && $2 == t' | head -n 1)
  if [ "$kind" = "written" ]; then
    if [ -z "$row" ]; then echo "release $release has no model that maps to table $table"; return 1; fi
    if [ "$(printf '%s' "$row" | cut -f3)" = "1" ]; then echo "release $release marks the model of $table @@ignore"; return 1; fi
    row=$(printf '%s\n' "$schema" | awk -F'\t' -v t="$table" -v c="$column" '$1 == "field" && $2 == t && $3 == c' | head -n 1)
    if [ -z "$row" ]; then echo "release $release has no field that maps to $target"; return 1; fi
    if [ "$(printf '%s' "$row" | cut -f5)" = "1" ]; then echo "release $release marks the field of $target @ignore"; return 1; fi
    if [ "$(printf '%s' "$row" | cut -f4)" != "1" ]; then echo "release $release has the field of $target optional, so it does not write it on every insert"; return 1; fi
    return 0
  fi
  if [ -z "$column" ]; then
    if printf '%s\n' "$schema" | awk -F'\t' -v t="$table" '$1 == "enum" && $2 == t { found = 1 } END { exit !found }'; then
      echo "release $release still has an enum that maps to type $table"; return 1
    fi
    if [ -n "$row" ] && [ "$(printf '%s' "$row" | cut -f3)" != "1" ]; then
      echo "release $release still has a model that maps to table $table without @@ignore"; return 1
    fi
    return 0
  fi
  if printf '%s\n' "$schema" | awk -F'\t' -v t="$table" '$1 == "enum" && $2 == t { found = 1 } END { exit !found }'; then
    # <Type>.<value>: PostgreSQL keeps tables and types in one namespace, so the name is an enum.
    if printf '%s\n' "$schema" | awk -F'\t' -v t="$table" -v c="$column" '$1 == "value" && $2 == t && $3 == c { found = 1 } END { exit !found }'; then
      echo "release $release still has the value $column in the enum that maps to type $table"; return 1
    fi
    return 0
  fi
  if [ -z "$row" ] || [ "$(printf '%s' "$row" | cut -f3)" = "1" ]; then return 0; fi
  row=$(printf '%s\n' "$schema" | awk -F'\t' -v t="$table" -v c="$column" '$1 == "field" && $2 == t && $3 == c' | head -n 1)
  if [ -n "$row" ] && [ "$(printf '%s' "$row" | cut -f5)" != "1" ]; then
    echo "release $release still has the field of $target without @ignore"; return 1
  fi
  return 0
}

marker_help() {
  local kind="$1" target="$2"
  if [ "$kind" = "written" ]; then
    echo "-- contract: $target written since vX.Y.Z, where release vX.Y.Z has the field of $target required"
  elif [ "${target%%.*}" = "$target" ]; then
    echo "-- contract: $target unused since vX.Y.Z, where release vX.Y.Z has no model or enum that maps to $target, or marks its model @@ignore"
  else
    echo "-- contract: $target unused since vX.Y.Z, where release vX.Y.Z has no field or enum value that maps to $target, or marks the field @ignore"
  fi
}

unreleased=0
for file in prisma/migrations/*/migration.sql; do
  [ -f "$file" ] || continue
  git cat-file -e "$tag:$file" 2>/dev/null && continue
  unreleased=$((unreleased + 1))
  records=$(read_migration "$file")
  [ -n "$records" ] || continue
  while IFS=$'\t' read -r what line a b c; do
    case "$what" in
      badmarker)
        echo "checks/migrations.sh: $file:$line: '$a' is not a contract marker. Write '-- contract: <Table>.<column> unused since vX.Y.Z', '-- contract: <Table> unused since vX.Y.Z' or '-- contract: <Table>.<column> written since vX.Y.Z'." >&2
        bad=1
        ;;
      fail)
        echo "checks/migrations.sh: $file:$line: $a: $b. Add a DEFAULT, or add the column nullable, write it on every insert in this release and set NOT NULL in the next with '-- contract: <Table>.<column> written since vX.Y.Z'." >&2
        bad=1
        ;;
      need)
        kind="$a" target="$b" stmt="$c"
        release=$(printf '%s\n' "$records" | awk -F'\t' -v t="$target" -v k="$kind" '$1 == "marker" && $3 == t && $4 == k { print $5; exit }')
        if [ -z "$release" ]; then
          echo "checks/migrations.sh: $file:$line: $stmt breaks the pods of $tag during the upgrade. It needs the marker $(marker_help "$kind" "$target")." >&2
          bad=1
          continue
        fi
        if ! git rev-parse --quiet --verify "refs/tags/$release^{commit}" >/dev/null; then
          echo "checks/migrations.sh: $file:$line: $stmt has the marker '$kind since $release', but tag $release does not exist." >&2
          bad=1
          continue
        fi
        # The marker names the release since which the claim holds. The pods that run during the
        # upgrade are those of the latest release, so the claim must hold there too (DI-21.246).
        for at in "$release" "$tag"; do
          if ! why=$(prove "$at" "$target" "$kind"); then
            echo "checks/migrations.sh: $file:$line: $stmt has the marker '-- contract: $target $kind since $release', but $why." >&2
            bad=1
            break
          fi
          [ "$release" = "$tag" ] && break
        done
        ;;
    esac
  done <<< "$records"
done
if [ "$bad" -eq 0 ]; then
  echo "checks/migrations.sh: $unreleased unreleased migrations only expand the schema, or carry a proven contract marker."
fi
exit "$bad"

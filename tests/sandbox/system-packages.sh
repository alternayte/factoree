#!/bin/sh
# docs/specs/system-packages.md. Runs as root in tests/sandbox/system-packages.Dockerfile and checks,
# as `agent`, that the helper installs once, seals, and refuses everything else.
set -u
helper=/opt/factoree/bin/factoree-system-packages
seal=/var/lib/factoree/system-packages.sealed
failures=0
as_agent() { runuser -u agent -- sh -c "$1" >/tmp/out 2>&1; echo $?; }
expect() {
  # expect <description> <wanted exit code or "nonzero"> <command run as agent>
  got=$(as_agent "$3")
  if { [ "$2" = nonzero ] && [ "$got" -ne 0 ]; } || [ "$got" = "$2" ]; then
    echo "ok   $1"
  else
    echo "FAIL $1: exit $got, wanted $2"; sed 's/^/     /' /tmp/out; failures=$((failures + 1))
  fi
}

# A name apt-get would read as a regular expression is refused, and the call still seals.
expect "a name that only a regular expression matches is refused" 64 "sudo -n $helper lib.2"
expect "the refused call sealed" 0 "test -e $seal"
rm -f "$seal"

# A failed install still seals, so nothing after it installs.
expect "an unknown package fails" nonzero "sudo -n $helper factoree-no-such-package"
expect "the failed call sealed" 0 "test -e $seal"
expect "a new name after the failed call is refused" 77 "sudo -n $helper jq"

# The first call installs and seals.
rm -f "$seal"
# libz-dev is a virtual name that only zlib1g-dev provides, so dpkg never lists it as installed.
expect "two packages install, one of them virtual" 0 "sudo -n $helper jq libz-dev"
expect "the installed tool runs" 0 "jq --version"
expect "the same names pass again, the virtual one from the seal" 0 "sudo -n $helper libz-dev jq"
expect "a new name is refused once sealed" 77 "sudo -n $helper sqlite3"
expect "a call with no name passes once sealed" 0 "sudo -n $helper"
expect "a removal is refused" 64 "sudo -n $helper sudo-"
expect "an option is refused" 64 "sudo -n $helper --allow-unauthenticated"
expect "an upper-case name is refused" 64 "sudo -n $helper Jq"

# sudo runs the helper and nothing else, with no environment of the caller.
expect "sudo refuses any other command" nonzero "sudo -n id"
expect "sudo refuses an environment variable" nonzero "sudo -n APT_CONFIG=/tmp/apt.conf $helper jq"
expect "apt-get fails without root" nonzero "apt-get install -y sqlite3"
expect "the agent cannot remove the seal" nonzero "rm -f $seal && test ! -e $seal"
expect "sudo -l lists the helper" 0 "sudo -n -l $helper"

# A fresh sandbox with no list seals with one call.
rm -f "$seal"
expect "a call with no name seals a fresh sandbox" 0 "sudo -n $helper"
expect "after that seal a new name is refused" 77 "sudo -n $helper sqlite3"

if [ "$failures" -ne 0 ]; then echo "$failures check(s) failed"; exit 1; fi
echo "all checks passed"

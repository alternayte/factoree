#!/bin/bash
# DI-21.687. Runs as root in the sandbox image, with sandbox/factoree-docker-start at /start.sh and a
# saved busybox image at /busybox.tar. An outgoing connection of the sandbox holds a port of the range
# of Linux, and each container with a random published port must still start.
set -u
range=/proc/sys/net/ipv4/ip_local_port_range
if [ "$(id -u)" = 0 ]; then
  before=$(cat $range)
  echo "32776 32777" >$range
  node -e "
    const net = require('node:net');
    net.createServer(() => {}).listen(9999, '127.0.0.1', () => net.connect(9999, '127.0.0.1'));" &
  sleep 1
  echo "$before" >$range
  exec setpriv --reuid agent --regid agent --init-groups env HOME=/home/agent USER=agent bash "$0"
fi

export XDG_RUNTIME_DIR="$HOME/.docker/run" DOCKER_HOST="unix://$HOME/.docker/run/docker.sock"
sh /start.sh || exit 1
docker load -q -i /busybox.tar || exit 1
failures=0
for _ in $(seq 10); do
  docker run -d -p 5432 busybox sleep 300 >/tmp/out 2>&1 || { cat /tmp/out; failures=$((failures + 1)); }
done
docker ps --format '{{.Ports}}'
[ "$failures" = 0 ] && echo "ok   10 containers with a random port start" || { echo "FAIL $failures of 10 containers did not start"; exit 1; }

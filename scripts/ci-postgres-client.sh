#!/usr/bin/env bash
set -euo pipefail

# The recovery and import jobs use Ubuntu 24.04 and PostgreSQL 16 service containers.
client_dir=/usr/lib/postgresql/16/bin
matching_clients() {
  local tool version
  for tool in psql pg_dump pg_restore; do
    [[ -x "$client_dir/$tool" ]] || return 1
    version=$("$client_dir/$tool" --version) || return 1
    [[ "$version" == "$tool (PostgreSQL) 16."* ]] || return 1
  done
}

if ! matching_clients; then
  # Only Ubuntu's signed archive is needed for postgresql-client-16 on Noble.
  ubuntu_sources=/etc/apt/sources.list.d/ubuntu.sources
  [[ -s "$ubuntu_sources" ]]
  apt_sources=(-o "Dir::Etc::sourcelist=$ubuntu_sources" -o "Dir::Etc::sourceparts=-")
  sudo apt-get "${apt_sources[@]}" update -qq
  sudo apt-get "${apt_sources[@]}" install -y postgresql-client-16
fi

if ! matching_clients; then
  echo "PostgreSQL 16 psql, pg_dump and pg_restore are required." >&2
  exit 1
fi
echo "$client_dir" >> "$GITHUB_PATH"

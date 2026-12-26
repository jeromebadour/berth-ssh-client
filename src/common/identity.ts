// What to run on a box to see its identity there, for comparing with what answered Berth. Optional since G1
// (2026-12-21): the way in is to accept what answered, as MobaXterm does. These only print. Berth's key is not
// in them and nothing about the box is changed by them. A box is Linux or Windows, and both are offered
// because which one it is cannot be known before signing in.
export const IDENTITY_LINUX = 'for f in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf "$f"; done';
export const IDENTITY_WINDOWS = 'Get-ChildItem "$env:ProgramData\\ssh\\ssh_host_*_key.pub" | ForEach-Object { ssh-keygen -lf $_.FullName }';

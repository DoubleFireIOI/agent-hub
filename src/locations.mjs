// Shared machine locations used by setup, doctor, and hooks.
import os from 'node:os';
import path from 'node:path';

export function homeDir() {
  return process.env.AGENT_BRIDGE_HOME || os.homedir();
}

export function skillSourcePaths() {
  const home = homeDir();
  return [
    { label: 'agents', path: path.join(home, '.agents', 'skills'), description: 'DSH/Agent Skills global' },
    { label: 'codex', path: path.join(home, '.codex', 'skills'), description: 'Codex global skills' },
    { label: 'gemini-config', path: path.join(home, '.gemini', 'config', 'skills'), description: 'Antigravity global skills' },
    { label: 'gemini-antigravity', path: path.join(home, '.gemini', 'antigravity', 'skills'), description: 'Antigravity app skills' },
  ];
}

export function antigravityPluginPath(config) {
  const root = config?.antigravity?.global_config_dir || path.join(homeDir(), '.gemini', 'config');
  return path.join(root, 'plugins', config?.antigravity?.plugin_name || 'agent-bridge');
}

export function dshProfilePath(config) {
  const home = homeDir();
  return path.join(home, '.dsh', 'profiles', config?.dsh?.profile || 'agent-executor');
}

export function dshCredentialsPath(config) {
  return config?.dsh?.credential_file || path.join(homeDir(), '.dsh', '.credentials.yaml');
}

export function antigravityDaemonDir() {
  return path.join(homeDir(), '.gemini', 'antigravity', 'daemon');
}

export function antigravityBrainDir() {
  return path.join(homeDir(), '.gemini', 'antigravity', 'brain');
}

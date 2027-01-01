const { resolve } = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
// src/machines.ts shares the desktop app's list logic: plain functions, no dependencies.
config.watchFolders = [...config.watchFolders, resolve(__dirname, '../desktop/src')];

module.exports = config;

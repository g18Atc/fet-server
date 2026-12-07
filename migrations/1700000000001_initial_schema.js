'use strict';

const fs = require('node:fs');
const path = require('node:path');

exports.up = (pgm) => {
  const schemaPath = path.resolve(__dirname, '../db/schema.sql');
  const schemaSql = fs.readFileSync(schemaPath, 'utf8');
  pgm.sql(schemaSql);
};

exports.down = () => {};

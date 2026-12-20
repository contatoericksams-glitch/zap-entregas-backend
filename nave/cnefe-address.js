"use strict";
const fs=require("node:fs"), path=require("node:path"), {gunzipSync}=require("node:zlib");
const chunks=fs.readdirSync(__dirname).filter(f=>/^cnefe-\d{2}\.gzpart$/.test(f)).sort();
if(chunks.length!==7 || chunks.some((f,i)=>f!==`cnefe-0${i}.gzpart`)) throw Error("Incomplete CNEFE bundle");
const entries=JSON.parse(gunzipSync(Buffer.concat(chunks.map(f=>fs.readFileSync(path.join(__dirname,f)))),{maxOutputLength:6_000_000}));
module.exports=entries;

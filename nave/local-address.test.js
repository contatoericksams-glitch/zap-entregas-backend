"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {buildCatalog}=require("./local-address");
const source={
 streets:[["Rua das Acácias","Toledo"],["Rua das Acácias","Ouro Verde do Oeste"],["Rua das Hortênsias","Toledo"]],
 addresses:[["Rua das Acácias","45","Bairro Fictício","Toledo",-24.72,-53.73,1],["Rua das Acácias","45","","Ouro Verde do Oeste",-24.79,-53.91,1]],
 places:[["Mercado Teste","Rua das Acácias","45","Bairro Fictício","Toledo",-24.72,-53.73,1],["Mercado Teste","Rua das Hortênsias","120","Centro","Toledo",-24.71,-53.72,1]]
};
test("typed lookup never selects an ambiguous city or makes up a house number",()=>{
 const c=buildCatalog(source);
 assert.equal(c.search("Rua das Acac").kind,"streets");
 assert.equal(c.search("R das Acacias 45").kind,"missing");
 assert.equal(c.search("R das Acacias, 45, Bairro Fictício, Toledo").point.label,"Rua das Acácias, 45, Bairro Fictício, Toledo");
 assert.equal(c.search("Rua das Acácias 46 Toledo").kind,"number_unmapped");
 assert.equal(c.search("R das Acacias 45 Ouro Verde").point.city,"Ouro Verde do Oeste");
});
test("preserves a pinpoint, using nearby written address only without competing candidates",()=>{
 const c=buildCatalog(source);
 assert.equal(c.search("Mercado Teste").options.length,2);
 assert.match(c.describePin({lat:-24.72,lng:-53.73}),/Acácias, 45/);
 assert.equal(c.describePin({lat:-24.72,lng:-53.731}),null);
 assert.equal(buildCatalog({...source,addresses:[...source.addresses,["Rua das Acácias","46","","Toledo",-24.72,-53.7301,1]]}).describePin({lat:-24.72,lng:-53.73}),null);
});

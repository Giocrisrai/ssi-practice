/**
 * Datos del video explicativo, calculados con los módulos de la práctica.
 * Imprime un JSON. Falla si alguna escena no muestra lo que dice.
 *
 * No agregar aquí soluciones de `ejercicios/`: los estudiantes usan este repositorio.
 */

import assert from "node:assert/strict";
import { BlockchainSimulada } from "../src/blockchain-simulator.js";
import { emitirCredencial } from "../src/credential.js";
import { crearDID } from "../src/did.js";
import { crearPresentacion } from "../src/presentation.js";
import { verificarPresentacion } from "../src/verifier.js";

const maria = crearDID("Maria");
const registro = crearDID("Civil registry");
const arrendadora = crearDID("Landlord");
const atributos = {
  "Full name": "María Elena García Rodríguez",
  "ID number": "001-1234567-8",
  Nationality: "Dominican",
  "Date of birth": "1990-03-15",
  "Place of birth": "Santiago de los Caballeros",
  Address: "Calle Las Flores 42, Santo Domingo",
  "Marital status": "Single",
  Sex: "Female",
};
const compartidos = ["Full name", "ID number", "Nationality"];

const cadena = new BlockchainSimulada();
const actores = [maria, registro, arrendadora];
for (const actor of actores) cadena.registrarDID(actor.registroBlockchain);
const { credencialVerificable: cedula, hashCredencial, registroBlockchain } =
  emitirCredencial(registro, maria.did, "IdentityCard", atributos);
cadena.anclarCredencial(registroBlockchain);
for (const valor of Object.values(atributos)) {
  assert.ok(!JSON.stringify(cadena).includes(valor), "hay datos personales en la cadena");
}

const presentar = (quien, credencial, desafio) =>
  crearPresentacion(
    quien, credencial, compartidos, arrendadora.did, "Apartment rental", desafio
  );
const verificar = (presentacion, quien = maria, desafios = new Set(["d"])) =>
  verificarPresentacion(
    presentacion, registro.claves.clavePublica, quien.claves.clavePublica,
    cadena.listaRevocacion, { destinatario: arrendadora.did, desafios }
  );

// --- Presentación correcta ---
const presentacion = presentar(maria, cedula, "d");
const recibido = presentacion.verifiableCredential[0].credentialSubject;
const pendientes = new Set(["d"]);
const aceptada = verificar(presentacion, maria, pendientes);
assert.ok(aceptada.esValida);

const comprobaciones = {
  "Firma del titular": ["Maria's signature", "She approved this request"],
  "Firma del emisor": ["Registry's signature", "The shared data was not altered"],
  "Pertenencia de la credencial": ["Owner", "The ID was issued to Maria"],
  "Vigencia de la credencial": ["Expiry date", "The ID is still valid"],
  "Estado de revocación": ["Revocation list", "The registry has not cancelled it"],
  "Frescura de la presentación": ["Recent", "Created in the last 30 minutes"],
  Destinatario: ["Recipient", "Addressed to this landlord"],
  "Desafío de un solo uso": ["One-time challenge", "Not used before"],
};
assert.deepEqual(
  aceptada.verificaciones.map((v) => v.paso), Object.keys(comprobaciones)
);

// --- Ataques: cada uno debe fallar justo en la comprobación que se nombra ---
const fallo = (resultados, paso) => {
  const malos = resultados.verificaciones
    .filter((v) => /^INV/.test(v.resultado)).map((v) => v.paso);
  assert.ok(!resultados.esValida && malos.includes(paso), `${paso}: ${malos}`);
  return comprobaciones[paso][0];
};
const alterada = structuredClone(cedula);
alterada.credentialSubject["ID number"] = "001-7654321-0";
const pedro = crearDID("Pedro");
const falso = crearDID("Civil registry");
const { credencialVerificable: falsa } =
  emitirCredencial(falso, maria.did, "IdentityCard", atributos);

const ataques = [
  ["Maria edits her ID number", verificar(presentar(maria, alterada, "d")), "Firma del emisor"],
  ["A fake registry issues the ID", verificar(presentar(maria, falsa, "d")), "Firma del emisor"],
  ["Pedro presents Maria's ID", verificar(presentar(pedro, cedula, "d"), pedro), "Pertenencia de la credencial"],
  ["Someone resends an accepted request", verificar(presentacion, maria, pendientes), "Desafío de un solo uso"],
].map(([nombre, resultados, paso]) => [nombre, `Stopped by: ${fallo(resultados, paso)}`]);

const corto = (texto, n) => `${texto.slice(0, n)}…`;
console.log(JSON.stringify({
  wallet: {
    private: Object.entries(atributos),
    public: [
      ...actores.map((a) => [`DID: ${a.nombre}`, corto(a.did, 28)]),
      ["Hash of the ID", corto(hashCredencial, 28)],
    ],
  },
  share: Object.entries(atributos).map(([clave, valor]) => [
    clave, valor,
    compartidos.includes(clave)
      ? recibido[clave]
      : `Hidden (hash ${corto(cedula.divulgacionSelectiva.resumenes[clave], 12)})`,
    compartidos.includes(clave),
  ]),
  verify: Object.values(comprobaciones),
  attacks: ataques,
}));

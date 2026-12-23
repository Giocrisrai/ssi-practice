/**
 * Módulo de Credenciales Verificables (Verifiable Credentials).
 *
 * Una Verifiable Credential es el equivalente digital de un documento oficial
 * (cédula, título universitario, certificado médico, etc.) pero con propiedades
 * criptográficas que permiten verificar su autenticidad sin contactar al emisor.
 *
 * Actores:
 * - Emisor (Issuer): La autoridad que emite la credencial (ej: Registro Civil)
 * - Titular (Holder): La persona que recibe y controla la credencial (ej: ciudadano)
 * - Verificador (Verifier): Quien necesita verificar la credencial (ej: arrendadora)
 */

import crypto from "node:crypto";
import { firmar, generarHash, resumirAtributo } from "./crypto-utils.js";

/**
 * Lo que el emisor firma para la divulgación selectiva: los datos generales de
 * la credencial y los resúmenes de sus atributos, sin ningún dato personal.
 * El verificador reconstruye este mismo objeto para comprobar la firma.
 */
export function contenidoSelectivo(credencial, resumenes) {
  return {
    id: credencial.id,
    type: credencial.type,
    issuer: credencial.issuer,
    issuanceDate: credencial.issuanceDate,
    expirationDate: credencial.expirationDate,
    titular: credencial.credentialSubject.id,
    resumenes,
  };
}

/**
 * Emite una Verifiable Credential.
 *
 * El emisor firma digitalmente la credencial con su clave privada.
 * Esto permite que cualquiera con la clave pública del emisor pueda
 * verificar que la credencial es auténtica.
 *
 * @param {object} emisor - Entidad emisora con DID y claves
 * @param {string} titularDID - DID del titular de la credencial
 * @param {string} tipo - Tipo de credencial (ej: "CedulaDeIdentidad")
 * @param {object} atributos - Datos de la credencial (nombre, fecha nacimiento, etc.)
 * @param {Date} expiracion - Fecha de expiración (opcional)
 */
export function emitirCredencial(
  emisor,
  titularDID,
  tipo,
  atributos,
  expiracion = null
) {
  const credencial = {
    "@context": [
      "https://www.w3.org/2018/credentials/v1",
      "https://www.w3.org/2018/credentials/examples/v1",
    ],
    id: `urn:uuid:${crypto.randomUUID()}`,
    type: ["VerifiableCredential", tipo],
    issuer: emisor.did,
    issuanceDate: new Date().toISOString(),
    expirationDate: expiracion
      ? expiracion.toISOString()
      : new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
    credentialSubject: {
      ...atributos,
      id: titularDID,
    },
  };

  // Divulgación selectiva (misma idea que el estándar SD-JWT, RFC 9901):
  // el emisor firma un resumen con sal de CADA atributo. Así el titular puede
  // mostrar unos y ocultar otros, y la firma del emisor se sigue verificando.
  const sales = {};
  const resumenes = [];
  for (const [clave, valor] of Object.entries(atributos)) {
    if (clave === "id") continue;
    sales[clave] = crypto.randomBytes(16).toString("hex");
    resumenes.push(resumirAtributo(sales[clave], clave, valor));
  }
  resumenes.sort(); // el orden no debe revelar a qué atributo corresponde cada uno

  credencial.divulgacionSelectiva = {
    resumenes,
    firmaEmisor: firmar(
      contenidoSelectivo(credencial, resumenes),
      emisor.claves.clavePrivada
    ),
    sales, // secretas: solo las conoce el titular
  };

  // El emisor firma la credencial con su clave privada
  const firma = firmar(credencial, emisor.claves.clavePrivada);

  const credencialVerificable = {
    ...credencial,
    proof: {
      type: "Ed25519Signature2020",
      created: new Date().toISOString(),
      verificationMethod: `${emisor.did}#clave-1`,
      proofPurpose: "assertionMethod",
      proofValue: firma,
    },
  };

  // Hash que podría anclarse en blockchain como prueba de emisión
  const hashCredencial = generarHash(credencial);

  return {
    credencialVerificable,
    hashCredencial,
    // Esto es lo que se registraría en blockchain (solo el hash, NO los datos)
    registroBlockchain: {
      hashCredencial,
      emisorDID: emisor.did,
      titularDID,
      tipo,
      timestamp: credencial.issuanceDate,
      // Nota: Los datos personales NO se guardan en blockchain
    },
  };
}

/**
 * Revoca una credencial. En un sistema real, esto se registraría en blockchain
 * o en una lista de revocación publicada por el emisor.
 *
 * @param {string} credencialId - El ID de la credencial (urn:uuid:...)
 * @param {object} emisor - La entidad emisora que revoca
 * @param {string} razon - Motivo de la revocación
 */
export function revocarCredencial(credencialId, emisor, razon) {
  return {
    credencialId,
    revocadaPor: emisor.did,
    razon,
    timestamp: new Date().toISOString(),
  };
}

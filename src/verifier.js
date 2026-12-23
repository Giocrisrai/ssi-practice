/**
 * Módulo de Verificación.
 *
 * El verificador (arrendadora, empleador, banco) puede comprobar:
 * 1. Que la credencial fue firmada por un emisor legítimo
 * 2. Que la presentación fue autorizada por el titular
 * 3. Que la credencial no ha expirado
 * 4. Que la credencial no ha sido revocada
 * 5. Que la credencial pertenece a quien la presenta
 * 6. Que la presentación es reciente, va dirigida a él y no se usó antes
 *
 * Todo esto SIN necesidad de contactar al emisor directamente.
 * Solo necesita la clave pública del emisor (disponible en blockchain).
 */

import {
  didDesdeClavePublica,
  resumirAtributo,
  verificarFirma,
} from "./crypto-utils.js";
import { contenidoSelectivo } from "./credential.js";

function didDeClave(clavePublica) {
  return didDesdeClavePublica(
    clavePublica.export({ type: "spki", format: "der" }).toString("hex")
  );
}

/**
 * Comprueba la credencial contra la clave pública del emisor.
 * Devuelve la descripción del problema, o null si todo está correcto.
 */
function problemaDelEmisor(cred, clavePublicaEmisor) {
  const { resumenes, firmaEmisor, sales } = cred.divulgacionSelectiva ?? {};
  if (!resumenes || !firmaEmisor || !sales) {
    return "La credencial no trae la firma del emisor";
  }
  if (cred.issuer !== didDeClave(clavePublicaEmisor)) {
    return "La credencial no fue emitida por el emisor esperado";
  }
  const firmaValida = verificarFirma(
    contenidoSelectivo(cred, resumenes),
    firmaEmisor,
    clavePublicaEmisor
  );
  if (!firmaValida) return "La firma del emisor no corresponde a esta credencial";

  // Cada dato debe corresponder a un resumen que el emisor firmó
  for (const [clave, valor] of Object.entries(cred.credentialSubject)) {
    if (clave === "id") continue;
    const firmado = Object.hasOwn(resumenes, clave) ? resumenes[clave] : null;
    const presentado = Object.hasOwn(sales, clave)
      ? resumirAtributo(sales[clave], clave, valor) === firmado
      : valor === `[OCULTO - hash: ${firmado?.substring(0, 16)}...]`;
    const autentico = firmado !== null && presentado;
    if (!autentico) return `El emisor no firmó el dato "${clave}"`;
  }
  return null;
}

/**
 * Verifica una Verifiable Presentation completa.
 * Realiza múltiples comprobaciones de seguridad.
 *
 * @param {object} esperado - Lo que el verificador sabe de su propia solicitud
 * @param {string} esperado.destinatario - Su DID: rechaza lo dirigido a otros
 * @param {Set<string>} esperado.desafios - Desafíos que entregó y nadie ha usado.
 *   Al aceptar una presentación, su desafío se elimina: sirve una sola vez.
 */
export function verificarPresentacion(
  presentacion,
  clavePublicaEmisor,
  clavePublicaTitular,
  listaRevocacion = [],
  { destinatario, desafios } = {}
) {
  const resultados = {
    verificaciones: [],
    esValida: true,
    detalles: {},
  };

  // 1. Verificar la firma del titular en la presentación
  const presentacionSinProof = { ...presentacion };
  delete presentacionSinProof.proof;

  const firmaValidaTitular = verificarFirma(
    presentacionSinProof,
    presentacion.proof.proofValue,
    clavePublicaTitular
  );

  resultados.verificaciones.push({
    paso: "Firma del titular",
    resultado: firmaValidaTitular ? "VÁLIDA" : "INVÁLIDA",
    descripcion: firmaValidaTitular
      ? "El titular autorizó esta presentación"
      : "La firma del titular no es válida - posible suplantación",
  });

  if (!firmaValidaTitular) resultados.esValida = false;

  const claveDelTitular =
    didDeClave(clavePublicaTitular) === presentacion.holder;
  const credenciales = presentacion.verifiableCredential;

  // Sin credenciales no hay nada que demostrar (y el ciclo no revisaría nada)
  if (!Array.isArray(credenciales) || credenciales.length === 0) {
    resultados.verificaciones.push({
      paso: "Contenido de la presentación",
      resultado: "INVÁLIDA",
      descripcion: "La presentación no trae ninguna credencial",
    });
    resultados.esValida = false;
  }
  const atributosRevelados = [];
  const atributosOcultos = [];

  // 2. Verificar que cada credencial fue firmada por el emisor y es del titular
  for (const cred of Array.isArray(credenciales) ? credenciales : []) {
    const problema = problemaDelEmisor(cred, clavePublicaEmisor);

    resultados.verificaciones.push({
      paso: "Firma del emisor",
      resultado: problema ? "INVÁLIDA" : "VÁLIDA",
      descripcion:
        problema ?? `Credencial y datos revelados firmados por ${cred.issuer}`,
    });

    if (problema) {
      resultados.esValida = false;
    } else {
      // Se informa lo que firmó el emisor, no las listas que escribió el titular
      const { resumenes, sales } = cred.divulgacionSelectiva;
      for (const clave of Object.keys(resumenes)) {
        const revelado =
          Object.hasOwn(sales, clave) &&
          Object.hasOwn(cred.credentialSubject, clave);
        (revelado ? atributosRevelados : atributosOcultos).push(clave);
      }
    }

    const esDelTitular =
      claveDelTitular && cred.credentialSubject.id === presentacion.holder;

    resultados.verificaciones.push({
      paso: "Pertenencia de la credencial",
      resultado: esDelTitular ? "VÁLIDA" : "INVÁLIDA",
      descripcion: esDelTitular
        ? "La credencial fue emitida para quien la presenta"
        : "La credencial pertenece a otra persona",
    });

    if (!esDelTitular) resultados.esValida = false;

    // 3. Verificar expiración
    const ahora = new Date();
    const expiracion = new Date(cred.expirationDate);
    const noExpirada = ahora < expiracion;

    resultados.verificaciones.push({
      paso: "Vigencia de la credencial",
      resultado: noExpirada ? "VIGENTE" : "EXPIRADA",
      descripcion: noExpirada
        ? `Válida hasta ${expiracion.toLocaleDateString("es-ES")}`
        : `Expiró el ${expiracion.toLocaleDateString("es-ES")}`,
    });

    if (!noExpirada) resultados.esValida = false;

    // 4. Verificar que no esté revocada
    const estaRevocada = listaRevocacion.some(
      (r) => r.credencialId === cred.id
    );

    resultados.verificaciones.push({
      paso: "Estado de revocación",
      resultado: estaRevocada ? "REVOCADA" : "NO REVOCADA",
      descripcion: estaRevocada
        ? "Esta credencial ha sido revocada por el emisor"
        : "La credencial no aparece en la lista de revocación",
    });

    if (estaRevocada) resultados.esValida = false;
  }

  // 5. Verificar que la presentación es reciente (anti-replay)
  const creacion = new Date(presentacion.created);
  const antiguedadMinutos = (Date.now() - creacion.getTime()) / 60000;
  // Se tolera 1 minuto de diferencia entre relojes; más allá, es una fecha futura
  const esReciente = antiguedadMinutos > -1 && antiguedadMinutos < 30;

  resultados.verificaciones.push({
    paso: "Frescura de la presentación",
    resultado: esReciente ? "RECIENTE" : "ANTIGUA",
    descripcion:
      esReciente
        ? `Creada hace ${Math.max(0, Math.round(antiguedadMinutos))} minutos`
        : "La presentación no es de los últimos 30 minutos - podría ser un ataque de replay",
  });

  if (!esReciente) resultados.esValida = false;

  // 6. Verificar que fue creada para este verificador y para esta solicitud
  const comprobar = (paso, seComprueba, correcto, descripcion) => {
    resultados.verificaciones.push({
      paso,
      resultado: !seComprueba ? "SIN COMPROBAR" : correcto ? "VÁLIDO" : "INVÁLIDO",
      descripcion: seComprueba
        ? descripcion
        : "El verificador no indicó qué valor esperaba",
    });
    if (seComprueba && !correcto) resultados.esValida = false;
  };
  comprobar(
    "Destinatario",
    destinatario !== undefined,
    presentacion.destinatario === destinatario,
    `Presentación dirigida a ${presentacion.destinatario}`
  );
  comprobar(
    "Desafío de un solo uso",
    desafios !== undefined,
    desafios?.has(presentacion.challenge),
    "Solo se acepta un desafío entregado por este verificador y no usado antes"
  );
  if (resultados.esValida) desafios?.delete(presentacion.challenge);

  // Resumen
  resultados.detalles = {
    titular: presentacion.holder,
    proposito: presentacion.proposito,
    atributosRevelados,
    atributosOcultos,
    destinatario: presentacion.destinatario,
  };

  return resultados;
}

// Comparación exacta: "INVÁLIDA" contiene el texto "VÁLIDA"
const RESULTADOS_CORRECTOS = ["VÁLIDA", "VIGENTE", "NO REVOCADA", "RECIENTE", "VÁLIDO"];

/**
 * Muestra un reporte legible de la verificación.
 */
export function imprimirReporteVerificacion(resultados) {
  console.log("\n" + "=".repeat(60));
  console.log("  REPORTE DE VERIFICACIÓN DE CREDENCIAL");
  console.log("=".repeat(60));

  for (const v of resultados.verificaciones) {
    const icono = RESULTADOS_CORRECTOS.includes(v.resultado)
      ? "[OK]"
      : v.resultado === "SIN COMPROBAR" ? "[--]" : "[!!]";

    console.log(`\n  ${icono} ${v.paso}: ${v.resultado}`);
    console.log(`      ${v.descripcion}`);
  }

  console.log("\n" + "-".repeat(60));
  console.log(`  RESULTADO FINAL: ${resultados.esValida ? "PRESENTACION VALIDA" : "PRESENTACION INVALIDA"}`);
  console.log("-".repeat(60));

  if (resultados.detalles.atributosRevelados.length > 0) {
    console.log(`\n  Datos compartidos: ${resultados.detalles.atributosRevelados.join(", ")}`);
  }
  if (resultados.detalles.atributosOcultos.length > 0) {
    console.log(`  Datos protegidos:  ${resultados.detalles.atributosOcultos.join(", ")}`);
  }
  console.log(`  Propósito: ${resultados.detalles.proposito}`);
  console.log("=".repeat(60) + "\n");
}

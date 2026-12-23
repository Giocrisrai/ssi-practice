/**
 * Tests de seguridad: cada uno es un ataque real que el verificador debe frenar.
 * Léelos como ejemplos: ¿qué pasaría si el verificador no revisara ese punto?
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { crearDID } from "../src/did.js";
import { emitirCredencial } from "../src/credential.js";
import { crearPresentacion } from "../src/presentation.js";
import { firmar, generarHash } from "../src/crypto-utils.js";
import {
  imprimirReporteVerificacion,
  verificarPresentacion,
} from "../src/verifier.js";

describe("Ataques que el verificador debe rechazar", () => {
  const maria = crearDID("María García");
  const registroCivil = crearDID("Registro Civil");
  const arrendadora = crearDID("Inmobiliaria Segura");
  const atributos = { nombre: "María", fechaNacimiento: "2010-03-15" };
  const { credencialVerificable } = emitirCredencial(
    registroCivil, maria.did, "CedulaDeIdentidad", atributos
  );

  const presentar = (titular, credencial, revelar) =>
    crearPresentacion(titular, credencial, revelar, arrendadora.did, "Arriendo");
  const verificar = (presentacion, titular = maria) =>
    verificarPresentacion(
      presentacion, registroCivil.claves.clavePublica, titular.claves.clavePublica
    );
  const paso = (resultados, nombre) =>
    resultados.verificaciones.find((v) => v.paso === nombre).resultado;
  // El atacante es el propio titular: puede volver a firmar lo que modificó
  const refirmar = (presentacion, titular) => {
    const { proof, ...contenido } = presentacion;
    return {
      ...contenido,
      proof: { ...proof, proofValue: firmar(contenido, titular.claves.clavePrivada) },
    };
  };

  it("el titular cambia su propia fecha de nacimiento", () => {
    const alterada = structuredClone(credencialVerificable);
    alterada.credentialSubject.fechaNacimiento = "1990-01-01";
    const resultados = verificar(presentar(maria, alterada, ["fechaNacimiento"]));

    assert.equal(paso(resultados, "Firma del titular"), "VÁLIDA");
    assert.equal(paso(resultados, "Firma del emisor"), "INVÁLIDA");
    assert.equal(resultados.esValida, false);
  });

  it("el titular agrega un dato que el emisor nunca firmó", () => {
    const presentacion = structuredClone(
      presentar(maria, credencialVerificable, ["nombre"])
    );
    presentacion.verifiableCredential[0].credentialSubject.esMedica = true;

    assert.equal(verificar(refirmar(presentacion, maria)).esValida, false);
  });

  it("el titular extiende la vigencia de su credencial", () => {
    const presentacion = structuredClone(
      presentar(maria, credencialVerificable, ["nombre"])
    );
    presentacion.verifiableCredential[0].expirationDate = "2099-01-01T00:00:00.000Z";

    assert.equal(verificar(refirmar(presentacion, maria)).esValida, false);
  });

  it("un emisor falso firma la credencial, incluso haciéndose pasar por el real", () => {
    const falso = crearDID("Registro Civil");
    for (const emisor of [falso, { ...falso, did: registroCivil.did }]) {
      const { credencialVerificable: falsa } = emitirCredencial(
        emisor, maria.did, "CedulaDeIdentidad", atributos
      );
      assert.equal(verificar(presentar(maria, falsa, ["nombre"])).esValida, false);
    }
  });

  it("alguien presenta la credencial de otra persona", () => {
    const pedro = crearDID("Pedro");
    const resultados = verificar(
      presentar(pedro, credencialVerificable, ["nombre"]), pedro
    );

    assert.equal(paso(resultados, "Pertenencia de la credencial"), "INVÁLIDA");
    assert.equal(resultados.esValida, false);
  });

  it("se reutiliza una presentación antigua, o con fecha futura", () => {
    for (const minutos of [-31, 60]) {
      const presentacion = structuredClone(
        presentar(maria, credencialVerificable, ["nombre"])
      );
      presentacion.created = new Date(Date.now() + minutos * 60000).toISOString();
      const resultados = verificar(refirmar(presentacion, maria));

      assert.equal(paso(resultados, "Firma del titular"), "VÁLIDA");
      assert.equal(resultados.esValida, false);
    }
  });

  it("el verificador no puede adivinar un dato oculto probando valores", () => {
    const presentacion = presentar(maria, credencialVerificable, ["nombre"]);
    const texto = JSON.stringify(presentacion);
    const { fechaNacimiento } = credencialVerificable.divulgacionSelectiva.sales;

    assert.ok(!texto.includes(atributos.fechaNacimiento));
    assert.ok(!texto.includes(fechaNacimiento), "la sal oculta no se comparte");
    assert.ok(!texto.includes(generarHash(atributos.fechaNacimiento).substring(0, 16)));
  });

  it("el titular envía una presentación sin ninguna credencial", () => {
    const presentacion = presentar(maria, credencialVerificable, ["nombre"]);
    for (const vacia of [[], undefined]) {
      const alterada = refirmar(
        { ...presentacion, verifiableCredential: vacia }, maria
      );
      assert.equal(verificar(alterada).esValida, false);
    }
  });

  it("el titular inventa un atributo oculto usando el hash de otro", () => {
    const presentacion = structuredClone(
      presentar(maria, credencialVerificable, ["nombre"])
    );
    const sujeto = presentacion.verifiableCredential[0].credentialSubject;
    sujeto.licenciaMedica = sujeto.fechaNacimiento;

    assert.equal(verificar(refirmar(presentacion, maria)).esValida, false);
  });

  it("el titular declara haber revelado algo que mantiene oculto", () => {
    const presentacion = presentar(maria, credencialVerificable, ["nombre"]);
    const { detalles } = verificar(
      refirmar(
        { ...presentacion, atributosRevelados: ["mayorDeEdad"], atributosOcultos: [] },
        maria
      )
    );

    assert.deepEqual(detalles.atributosRevelados, ["nombre"]);
    assert.deepEqual(detalles.atributosOcultos, ["fechaNacimiento"]);
  });

  it("se reenvía una presentación ya usada, o dirigida a otro verificador", () => {
    const desafios = new Set(["desafio-1"]);
    const presentacion = crearPresentacion(
      maria, credencialVerificable, ["nombre"], arrendadora.did, "Arriendo", "desafio-1"
    );
    const recibir = (destinatario, pendientes = desafios) =>
      verificarPresentacion(
        presentacion, registroCivil.claves.clavePublica, maria.claves.clavePublica,
        [], { destinatario, desafios: pendientes }
      );

    assert.equal(recibir(crearDID("Banco").did).esValida, false);
    assert.equal(recibir(arrendadora.did, new Set(["otro"])).esValida, false);
    assert.equal(recibir(arrendadora.did).esValida, true);
    assert.equal(recibir(arrendadora.did).esValida, false, "segundo uso");
  });

  it("el reporte no marca como correcta una firma inválida", (t) => {
    const lineas = [];
    t.mock.method(console, "log", (linea) => lineas.push(linea));
    imprimirReporteVerificacion(
      verificar({
        ...presentar(maria, credencialVerificable, ["nombre"]),
        proposito: "Otro propósito",
      })
    );

    assert.ok(lineas.some((l) => l.includes("[!!] Firma del titular: INVÁLIDA")));
  });
});

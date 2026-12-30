// Los secretos no salen de wrangler.jsonc (no van al repositorio), asi que se
// declaran aqui y se cargan con `wrangler secret put`.
declare global {
  /** Búsqueda de un código fuera de la hoja (#406). */
  interface BusquedaUpc { id: string; upc: string; tipo?: 'upc' }
  /** Búsqueda web de precio actual para una pieza sin precio (#1067). */
  interface BusquedaPrecio {
    id: string;
    tipo: 'precio';
    nombre: string;
    marca: string;
    categoria: string;
    pedidoPor?: string;
  }
  type BusquedaCola = BusquedaUpc | BusquedaPrecio;
  interface Env {
    /** Cola de búsquedas por código o precio; sin ella (local, pruebas) se busca inline/waitUntil. */
    BUSQUEDAS?: Queue<BusquedaCola>;
    ANTHROPIC_API_KEY: string;
    IMAGES: ImagesBinding;
    GEMINI_API_KEY: string;
    /** Alterno: alguna instancia guarda la llave con este nombre. */
    GEMINI2_API_KEY?: string;
    /** API key de Agent Platform (Vertex, Issue #363). Si existe, Gemini va por Vertex. */
    VERTEX_API_KEY?: string;
    /** 'claude' (por defecto) o 'gemini'. Por instancia, en wrangler.jsonc. */
    MODELO_ANALISIS?: string;
    /** 'si' = buscar el precio en la web en vez de estimarlo de memoria. */
    BUSQUEDA_WEB?: string;
    /** Hostname que solo sirve la camara. Vacio = una sola puerta, como antes. */
    HOST_VENDEDOR?: string;
    /** 'sandbox' en wrangler.sandbox.jsonc: pinta la franja en todas las pantallas. */
    AMBIENTE?: string;
    /** Eventos de WhatsApp guardados por el Worker del WhatsApp (Issue #287). Solo produccion. */
    WHATSAPP_EVENTOS?: KVNamespace;
    /** Envio de respuestas desde el sitio de personal (Issue #290). Secreto: wrangler secret put. */
    WHATSAPP_ACCESS_TOKEN?: string;
    WHATSAPP_PHONE_NUMBER_ID?: string;
    /** #1150: nombre de la plantilla de Meta con la que sale la bienvenida al socio tras el alta en caja. Vacío = no se ofrece. */
    WHATSAPP_PLANTILLA_BIENVENIDA?: string;
    /** Idioma de esa plantilla en Meta; vacío = es_MX. */
    WHATSAPP_PLANTILLA_BIENVENIDA_IDIOMA?: string;
    /** #1150: 'si' = recorre la bienvenida sin llamar a Meta (solo sandbox, que no tiene token de WhatsApp). */
    WHATSAPP_BIENVENIDA_SIMULAR?: string;
    /** #1137: nombre de la plantilla de autenticación de Meta («Copiar código») con la que la caja manda el código para gastar Dolarones. Vacío = la caja no ofrece el botón. */
    WHATSAPP_PLANTILLA_CODIGO?: string;
    /** Idioma de esa plantilla en Meta; vacío = es_MX. */
    WHATSAPP_PLANTILLA_IDIOMA?: string;
    /** Token del asistente de WhatsApp (Issue #296). Secreto: el mismo valor va en el Worker de WhatsApp. */
    ASISTENTE_TOKEN?: string;
    /** Avisos al dueno por correo (Issue #75, avisos.ts). Binding send_email; ausente en pruebas. */
    CORREO?: SendEmail;
    /** Llave privada VAPID (JWK P-256) de las notificaciones push (Issue #600, push.ts). Secreto: wrangler secret put. */
    VAPID_JWK?: string;
    /** Solo `wrangler dev` con `--var ACCESS_EQUIPO:local`: el correo con el que se entra. */
    DEV_USUARIO?: string;
    /** Client ID del service token de Access de la PC de la caja (#603, cep.ts): lo unico que entra a /api/cep/*. Ausente = cerrado. Secreto: wrangler secret put. */
    CEP_CLIENT_ID?: string;
    /** #1154: 'si' = los pagos reportados por WhatsApp se verifican solos con Banxico (el script de tools/cep_verificar.py ya corre). */
    CEP_REPORTES?: string;
    /** Solo con ACCESS_EQUIPO:local: el Client ID con el que entra la PC de la caja. */
    DEV_SERVICIO?: string;
    /** Tope por IP a la API del host público (binding ratelimits de wrangler.jsonc). Ausente = sin tope (local, pruebas). */
    LIMITE_PORTAL?: RateLimit;
    /** Eventos de la ficha del catálogo (Issue #651, catalogo.ts). Workers Analytics Engine; ausente en local y pruebas = no se guarda nada. */
    EVENTOS?: AnalyticsEngineDataset;
    /** Host público exacto. Ausente = portal inaccesible. */
    HOST_PORTAL?: string;
    /** Host de las revendedoras (#991), fuera de Access, con acceso por SMS de Firebase. Ausente = no existe esa puerta. */
    HOST_REVENDEDORA?: string;
    FIREBASE_PROJECT_ID?: string;
    FIREBASE_WEB_API_KEY?: string;
    FIREBASE_AUTH_DOMAIN?: string;
    /** Textos finales aprobados; se muestran antes de la aceptación o del SMS. */
    PORTAL_BASES_TEXTO?: string;
    PORTAL_AVISO_TEXTO?: string;
    /** Banco, CLABE y titular para transferir un apartado (#668). Texto libre que pone Isaac en el panel; nunca en el repo. Ausente = el portal ofrece pedirlos por WhatsApp. Va también en el mensaje de la revendedora a su cliente (#1261). */
    PORTAL_DATOS_PAGO?: string;
    /** Requiere texto legal aprobado y despliegue coordinado. */
    BASES_APROBADAS_VERSION?: string;
    PORTAL_REGISTRO_ABIERTO?: string;
    // Issue #611: 'si' reactiva los premios de apertura (registro y llegada). Ausente = no se otorgan nuevos.
    PREMIOS_APERTURA?: string;
    PROMOCION_INICIO?: string;
    /** Promo de noviembre (#684), ISO UTC: las tres o ninguna (apagada). Periodo [inicio, fin) y vencimiento del bono. */
    PROMO_META_INICIO?: string;
    PROMO_META_FIN?: string;
    PROMO_META_VENCE?: string;
    /** Bono de reinauguracion (#1069), apagado si falta cualquiera. Ventana [inicio, fin) y vencimiento del bono (ISO UTC; vence despues del fin). */
    REINAUG_INICIO?: string;
    REINAUG_FIN?: string;
    REINAUG_VENCE?: string;
    /** Dinero pagado minimo en un ticket (centavos), bonos por tienda y "tienda:centavos de D" (p. ej. "salk:15000,romero:15000"). */
    REINAUG_MINIMO?: string;
    REINAUG_CUPO?: string;
    REINAUG_TIENDAS?: string;
    /** Referidos (#489, #597): 'si' da código a todo socio del portal. Ausente = apagado. */
    REFERIDOS_ABIERTO?: string;
    REFERIDOS_EN_TIENDA?: string;
    /** Bot de grupos de WhatsApp (#1159): 'si' lo enciende; ausente = apagado. Solo se cambia desde /cm; el catálogo público lo publica como `bot_grupos_activo`. */
    BOT_GRUPOS_ACTIVO?: string;
    /** Emisión de vales anónimos: ausente = apagada, requiere bases finales. */
    VALES_ABIERTOS?: string;
    /** Promo de inauguracion (ISO, UTC): ambas o ninguna. Quitarlas y desplegar la apaga. */
    PROMO_DESDE?: string;
    PROMO_HASTA?: string;
    /** Buen Fin (Issue #772), ISO UTC: ambas o ninguna. Descuento por pieza dentro de [desde, hasta). Quitarlas y desplegar lo apaga. */
    BUENFIN_DESDE?: string;
    BUENFIN_HASTA?: string;
    /** Tiendas con Buen Fin, separadas por comas (p. ej. "soledad"). Ausente = todas. */
    BUENFIN_TIENDAS?: string;
    /** Cuantos tickets reciben la promo (Issue #250). Ausente = sin tope. */
    PROMO_CUPO?: string;
    /** Conteo de alto valor (Issue #219): precio minimo en centavos. Ausente = 30000. */
    CONTEO_UMBRAL?: string;
    /** Mercado Libre (Issue #170). Secretos con `wrangler secret put`; ML_REDIRECT_URI es var. */
    ML_CLIENT_ID?: string;
    ML_CLIENT_SECRET?: string;
    /** base64 de 32 bytes: cifra los tokens de ML en D1 (AES-GCM). */
    ML_LLAVE_TOKENS?: string;
    /** Segmento secreto de la URL de notificaciones: /api/ml/notificaciones/<esto>. */
    ML_RUTA_NOTIFICACIONES?: string;
    /** Copia semanal de D1 (#1275, respaldo.ts). Almacén R2 aparte: ninguna ruta HTTP lo usa. Ausente = no configurado. */
    RESPALDOS?: R2Bucket;
    /** Token de API con permiso D1: Edit, para exportar. Secreto: wrangler secret put. */
    RESPALDO_TOKEN?: string;
    /** ID de la cuenta de Cloudflare. Secreto: wrangler secret put. */
    RESPALDO_CUENTA?: string;
    /** El database_id de la base a exportar (var de wrangler.jsonc). */
    RESPALDO_D1_ID?: string;
    /** Debe ser identica a la registrada en la app de ML. */
    ML_REDIRECT_URI?: string;
    /** 'no' = no usar PKCE (solo si la app de ML se creo sin esa casilla). */
    ML_PKCE?: string;
    /** Pago con tarjeta en línea (Issue #1118, mercadopago.ts): apagado si falta cualquiera de los tres. Secreto: wrangler secret put. */
    MP_ACCESS_TOKEN?: string;
    /** Firma de las notificaciones de Mercado Pago (x-signature). Secreto: wrangler secret put. */
    MP_FIRMA_SECRETA?: string;
    /** Segmento secreto de la URL de notificaciones: /api/mp/notificaciones/<esto>. Secreto: wrangler secret put. */
    MP_RUTA_NOTIFICACIONES?: string;
    /** 'si' = eldolaron.com ofrece la compra con tarjeta sin mandar al portal, y los correos enlazan al ticket del sitio (Issue #1316). Solo en producción. */
    COMPRA_EN_SITIO?: string;
    /** Public Key de Mercado Pago (#1318): enciende el formulario de tarjeta en eldolaron.com. No es secreta; vacía = apagado. */
    MP_LLAVE_PUBLICA?: string;
    /** Cobro con la terminal Mercado Pago Point (Issue #1179, point.ts): apagado si falta cualquiera de los dos. Secretos: wrangler secret put. */
    POINT_ACCESS_TOKEN?: string;
    /** JSON `{ "<caja>": "<terminal_id>" }`: la terminal de cada caja. Una caja que no está ahí cobra a mano. */
    POINT_TERMINALES?: string;
  }
}

export {};

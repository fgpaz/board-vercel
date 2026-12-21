# Recepción candidata de fotos de membresía

Desactivada por defecto. `BOARD_MEMBERSHIP_PHOTO=off` (o ausente) no monta ninguna ruta. `BOARD_MEMBERSHIP_PHOTO=on` habilita únicamente `POST /api/v1/board/membership/photo` en el wrapper Node y exige `BOARD_MEMBERSHIP_TENANT`, `BOARD_MEMBERSHIP_PROJECT` y `BOARD_MEMBERSHIP_EPOCH`. La autenticación del receptor es explícita y tiene dos modos excluyentes; la configuración incompleta, desconocida o mezclada con el otro modo impide arrancar. Los valores se configuran por referencia en el despliegue; nunca se registran tokens, pruebas DPoP ni secretos.

## Modos de autenticación

### Access (por defecto)

Es el comportamiento vigente y el valor de producción. Con `BOARD_MEMBERSHIP_CAVERNA` ausente o `off`, requiere `BOARD_MEMBERSHIP_ACCESS_AUD` y `BOARD_MEMBERSHIP_ACCESS_CLIENT_ID`, además del dominio del equipo Access y la audiencia humana existentes. El Client ID público dedicado se configura por referencia; no es el secreto del token de servicio. La audiencia dedicada debe ser distinta de la humana. Cualquier variable `BOARD_MEMBERSHIP_CAVERNA_*` junto a este modo se rechaza al arrancar.

### Token de servicio de Caverna (opt-in)

Con `BOARD_MEMBERSHIP_CAVERNA=on` el receptor verifica localmente un token de servicio `at+jwt` y una prueba DPoP de Caverna, sin usar Access ni cookies. Requiere la configuración completa y exclusiva:

| Variable | Qué fija |
| --- | --- |
| `BOARD_MEMBERSHIP_TENANT` | Tenant exacto de la foto y del token; debe coincidir con `BOARD_MEMBERSHIP_CAVERNA_TENANT`. |
| `BOARD_MEMBERSHIP_PROJECT` | Proyecto exacto de la foto. |
| `BOARD_MEMBERSHIP_EPOCH` | Época exacta de la foto. |
| `BOARD_MEMBERSHIP_CAVERNA_ISSUER` | Emisor canónico del token de Caverna. |
| `BOARD_MEMBERSHIP_CAVERNA_JWKS_URI` | JWKS público publicado bajo ese emisor; se consulta en caché, no por petición. |
| `BOARD_MEMBERSHIP_CAVERNA_AUDIENCE` | Audiencia exacta igual al destino configurado `${BOARD_URL}/api/v1/board/membership/photo`; en producción `https://board.contedi.com/api/v1/board/membership/photo`. |
| `BOARD_MEMBERSHIP_CAVERNA_TENANT` | Tenant exacto del token; debe igualar `BOARD_MEMBERSHIP_TENANT`. |
| `BOARD_MEMBERSHIP_CAVERNA_CLIENT_ID` | `client_id` exacto del token, reservado con prefijo `svc_*`. |
| `BOARD_MEMBERSHIP_CAVERNA_SUB` | `sub` exacto del emisor de la foto. |
| `BOARD_MEMBERSHIP_CAVERNA_DEVICE` | `device` exacto del emisor de la foto. |

El alcance esperado es fijo: `membership:write` exacto, sin alcances extra, ausentes ni duplicados. El token debe estar atado a una clave DPoP (`cnf.jkt` válido); la prueba se verifica contra esa huella con la clave pública declarada en su cabecera. No se configura ni almacena una clave secreta DPoP en Board. Cualquier variable `BOARD_MEMBERSHIP_ACCESS_AUD` o `BOARD_MEMBERSHIP_ACCESS_CLIENT_ID` junto a este modo, o cualquier `BOARD_MEMBERSHIP_CAVERNA_*` con el modo Access, convierte la configuración en mixta y se rechaza al arrancar.

## Orden de verificación y custodia

1. **Credencial de transporte.** Sólo el literal `POST /api/v1/board/membership/photo` llega al receptor. En Access se exige una única cabecera `Cf-Access-Jwt-Assertion` con RS256, JWKS del equipo Access, emisor exacto, expiración y una única audiencia dedicada; `common_name` firmado debe coincidir exactamente con el Client ID configurado. Falta o invalidez produce 401; un selector distinto con aserción válida produce 403. No se usan cookies, bearer ni cabeceras del par como identidad.
2. **Token Caverna (modo opt-in).** Se exige exactamente una cabecera `Authorization` con esquema `DPoP` y exactamente una cabecera `DPoP`; un `Bearer`, cabeceras repetidas o un `Authorization` inválido no recurren a Access, cookies ni cabeceras reenviadas. El token se verifica contra el JWKS configurado en caché (un `kid` desconocido puede forzar un refresco acotado; no hay llamada al emisor por petición), con `alg` RS256 estricto, `typ: at+jwt`, emisor canónico exacto, audiencia exacta, `tenant` y `client_id` exactos, `sub`/`device` presentes y no vacíos, `exp - iat <= 299 s`, `exp`/`iat` frescos, `jti` no vacío, alcance exacto `membership:write` y `cnf.jkt` válido.
3. **Prueba DPoP.** Se verifica una prueba `dpop+jwt` firmada con ES256 o EdDSA, con JWK público sin miembros privados, cuyo thumbprint coincida exactamente con `cnf.jkt`, con `htm` igual a `POST`, `htu` exacta al destino configurado (host y ruta), `ath` igual al hash SHA-256 base64url del token, `iat` dentro de ±60 s, `jti` no vacío y una caché de repeticiones por huella y `jti`. Un token copiado con otra clave, un `jkt` incorrecto o una prueba repetida se rechazan. Después se exige coincidencia exacta de `sub` y `device` configurados; un token y una prueba válidos de otro emisor reciben 403.
4. **Bytes y custodia.** Sólo tras la verificación completa se leen los bytes JSON sin transformar, hasta 256 KiB. Un cuerpo mayor produce 413 sin llegar a custodia. La única escritura es `boardMembership.receive` a través de la capacidad privada; valida esquema, frescura, revisión y digest y confirma la transacción SQLite. Sólo una confirmación durable devuelve el ACK de proyecto con destino Board; el rechazo produce 400 y no devuelve ACK. La lectura de custodia devuelve vínculos y roles, nunca permisos ni cambios de ACL. No se conecta a admisión humana ni notices.

## Fallos

| Caso | Respuesta | ACK / custodia |
| --- | --- | --- |
| Access: aserción ausente o inválida; Caverna: cabeceras ausentes/repetidas, esquema distinto, token o prueba inválidos, vencidos, reemplazados o repetidos, emisor/audiencia/tenant/client_id/scope/cnf.jkt/htm/htu/ath/iat incorrectos, JWKS inválido o no disponible | 401 `unauthorized` | Sin ACK, sin escritura |
| Access: `common_name` válido pero distinto del configurado; Caverna: token y prueba válidos con `sub` o `device` distintos de los configurados | 403 `forbidden` | Sin ACK, sin escritura |
| Cuerpo mayor que 256 KiB | 413 `body_too_large` | Sin ACK, sin escritura |
| Foto inválida o rechazo de custodia | 400 `rejected` | Sin ACK, sin escritura |

## Rollback y alcance

El modo Caverna está apagado por defecto y este cambio no modifica `compose.yaml` ni el valor de producción, que sigue usando Access. Revertir el commit restaura exactamente el comportamiento anterior; no hay migración ni datos de producción tocados y el formato de `board-membership.db` no cambia. Si en el futuro se activa el modo Caverna y se requiere rollback operativo, se retira `BOARD_MEMBERSHIP_CAVERNA=on` y se restaura la configuración Access en el despliegue; el almacén de custodia permanece intacto.

La activación y el aprovisionamiento reales (cliente `svc_*`, concesión, clave DPoP, política de borde, consumidor y verificación en producción) siguen siendo tareas separadas (#31485/#31464). Este cambio no crea credenciales, no retira Access, no modifica Cloudflare ni activa el consumidor. Canario de notices, API humana, semántica de la tienda de membresía y configuración de producción quedan fuera de alcance.

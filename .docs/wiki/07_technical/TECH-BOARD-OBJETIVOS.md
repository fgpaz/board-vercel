---
wiki_contract: WIKI-CONTRACT-v1
id: TECH-BOARD-OBJETIVOS
kind: technical
status: draft
title: "Lectura acotada de objetivos"
---
# Lectura acotada de objetivos

## Resumen

La lectura de objetivos debe recorrer páginas incluso cuando el filtro no devuelve notas.

## Mapa de componentes

Consumidor → `objectives.list` → página nativa → filtro de alcance. El cursor procede de la página original.

`objectives.list` empieza en `after=0` y filtra notas vivas `kind=note`, `intake=scope` de cada página nativa del canal, en orden cronológico. La continuación pertenece a la página **sin filtrar**: incluso una página filtrada vacía puede tener otra. `more` indica que la página nativa está llena; tras una página llena se debe leer otra, también cuando esta última resulte vacía. Si el cursor no avanza se informa de error. Esto depende del contrato del backend local A2; no implica compatibilidad con otros backends.

`objectives.get` usa la vista compacta para localizar el hilo y luego recorre sus respuestas, sin confundir la raíz que devuelve el hilo con la respuesta pedida. Exige ID y canal exactos, nota viva y revisión coincidente; vuelve a consultar la vista compacta antes de devolverla. El recorrido tiene un máximo de 100 páginas de 100 respuestas y comunica un resultado no resuelto si no encuentra la nota. El acceso lo controla la API nativa.

`objectives.tasks` comprueba de nuevo la nota, examina una página nativa de tareas del mismo canal y compara tokens completos de `goal` con el ID de la nota. Expone `scanned` y `more` sobre los resultados nativos, no sobre los filtrados. Una página vacía filtrada no demuestra que no haya tareas posteriores; un recorrido completo puede terminar sin ninguna. No cambia los filtros genéricos ni `needs`.

Cada página de `objectives.indexTasks` devuelve `anchor` con canal, ID y revisión de raíz, clave y ID y revisión de nota. Para continuar, el consumidor pasa ese objeto como quinto argumento `expected`, junto al cursor nativo. La lectura valida el ancla antes y después de consultar tareas; si falta o cambia el índice devuelve `null` (no una página parcial). Ante `null`, se descartan las páginas acumuladas y se reinicia desde la primera página sin ancla esperada. La omisión de `expected` sigue permitida, pero no protege la continuidad entre llamadas. Las páginas directas también comprueban la revisión de la nota después de consultar tareas y notifican un error si cambió.

`objectives.index` resuelve exclusivamente la raíz explícita del mismo canal y la entrada única del prefijo de la clave simbólica (por ejemplo, `CO` para `CO1`). Comprueba la raíz y la nota nativas y verificadas, su autoría, posición, revisión y etiquetas, y vuelve a comprobar la raíz. Una referencia ausente, obsoleta o denegada no identifica otro ámbito. `objectives.indexTasks` valida el índice y examina una página nativa de tareas: requiere el token completo en `goal` y `scope_root` explícito, salvo la propia tarea raíz indexada. Descarta tareas eliminadas o sin estado y no acepta filtros `label`, `latest` ni otro canal. `more`, `scanned` y cursor describen la página nativa; un cursor estancado produce error.

Una clave simbólica solo se admite si la nota citada declara exactamente ese ID una vez en una línea de lista independiente con el formato `- **CO1 · título**`. El prefijo debe coincidir con el índice; las menciones en prosa, citas, bloques de código y declaraciones duplicadas no conceden una referencia. La sintaxis identifica declaraciones dentro de la nota: la autoridad sigue dependiendo de la raíz, el canal, la procedencia y la revisión nativas verificadas. `objectives.indexCriteria` devuelve las declaraciones verificadas y sus anclas para una raíz, o `null` si no puede validar el conjunto. Cada ancla debe acompañar la apertura y paginación; un cambio invalida la selección y obliga a volver a cargar el índice.

Inspector abre las referencias directas o simbólicas con raíz explícita y carga la primera página de tareas, con continuación por páginas nativas. Desde una raíz indexada del listado permite abrir sus criterios verificados, aunque todavía no tengan tareas. Solo anuncia que no hay tareas tras agotar todas las páginas nativas sin encontrar ninguna; una página filtrada vacía no basta. Las referencias simbólicas sin raíz son incompletas; las ausentes, obsoletas o denegadas se muestran como no disponibles, sin buscar otro ámbito. Se conservan los enlaces a la nota y al hilo de tarea. La verificación funcional y en uso corresponde a la integración.

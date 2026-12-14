# Tareas pendientes de la suite Livre

## Sonido de Livi en la APK (conductor)
- Problema: en el navegador el audio de Livi se escucha bien; dentro de la APK se escucha mal.
- Hipótesis: la APK (WebView) envía el audio al dispositivo equivocado o con otra configuración. Hay que mandar el audio de la voz por el altavoz del teléfono y usar el micrófono del teléfono.
- Acción: revisar la configuración de audio del WebView (modo de audio, ruta de salida) y probar en el teléfono con la APK instalada.
- Estado: pendiente. Requiere generar y probar la APK.

## WhatsApp: "¿es para vos o para otra persona?"
- Falta: confirmación del Architect de que el agente pide nombre y teléfono de quien viaja.
- Falta: cambio de backend para guardar esos datos y mostrarlos en la tarjeta del chofer.
- Estado: pendiente de confirmación del Architect.

## Auditoría mobile
- Conductor: revisar pantallas con sesión iniciada (viaje activo, lista de viajes, chat, historial).
- Pasajeros: revisar pedido, seguimiento y cuenta con sesión iniciada.
- Chatbot: revisar el dashboard (detrás del login).
- Estado: pendiente de capturas o cuenta de prueba.

## Link de seguimiento tardío
- Demora de ~1 minuto entre la aceptación y la entrega en WhatsApp.
- Estado: pendiente de horas de entrega en Meta / ElevenLabs.


document.addEventListener('DOMContentLoaded', () => {

  // AÑO DEL FOOTER
  const year = document.getElementById('year');

  if (year) {
    year.textContent = new Date().getFullYear();
  }

  // MENÚ PARA CELULARES
  const menuToggle = document.getElementById('menuToggle');
  const mainNav = document.getElementById('mainNav');

  if (menuToggle && mainNav) {
    menuToggle.addEventListener('click', () => {
      mainNav.classList.toggle('open');
      menuToggle.textContent = mainNav.classList.contains('open') ? '✕' : '☰';
    });

    mainNav.querySelectorAll('a').forEach(link => {
      link.addEventListener('click', () => {
        mainNav.classList.remove('open');
        menuToggle.textContent = '☰';
      });
    });
  }

  // CAMBIAR ENTRE HERRAMIENTAS
  const tabs = document.querySelectorAll('.tool-tab');
  const panels = document.querySelectorAll('.tool-content');

  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      const selectedTool = tab.dataset.tool;

      tabs.forEach(item => item.classList.remove('active'));
      panels.forEach(panel => panel.classList.remove('active'));

      tab.classList.add('active');

      const selectedPanel = document.getElementById(`panel-${selectedTool}`);

      if (selectedPanel) {
        selectedPanel.classList.add('active');
      }
    });
  });

  // FORMATO DE TAMAÑOS
  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} bytes`;

    if (bytes < 1024 * 1024) {
      return `${(bytes / 1024).toFixed(1)} KB`;
    }

    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

// VISTA PREVIA DE PÁGINAS PDF
async function renderMergePreview(files) {
  const preview = document.getElementById('mergePreview');

  if (!preview) return;

  preview.innerHTML = '';

  if (!files.length) return;

  if (!window.pdfjsLib) {
    preview.textContent = 'No se pudo cargar el lector de PDF.';
    return;
  }

  for (const file of files) {
    const section = document.createElement('div');
    section.className = 'pdf-preview-file';

    const heading = document.createElement('h4');
    heading.textContent = file.name;

    section.appendChild(heading);
    preview.appendChild(section);

    try {
      const data = new Uint8Array(await file.arrayBuffer());

      const pdf = await window.pdfjsLib.getDocument({
        data
      }).promise;

      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
        const page = await pdf.getPage(pageNumber);
        const viewport = page.getViewport({ scale: 0.35 });

        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');

        canvas.width = viewport.width;
        canvas.height = viewport.height;

        await page.render({
          canvasContext: context,
          viewport
        }).promise;

        const card = document.createElement('div');
        card.className = 'pdf-page-card';

        const number = document.createElement('span');
        number.textContent = `Página ${pageNumber}`;

        card.appendChild(canvas);
        card.appendChild(number);
        section.appendChild(card);
      }
    } catch (error) {
      console.error('Error al mostrar PDF:', error);
      heading.textContent += ' (No se pudo mostrar la vista previa)';
    }
  }
}
 
  // SELECCIÓN DE ARCHIVOS
  const fileInputs = [
    { input: 'convertFile', output: 'convertFileName', type: 'image' },
    { input: 'compressFile', output: 'compressFileName', type: 'image' },
    { input: 'resizeFile', output: 'resizeFileName', type: 'image' },
    { input: 'pdfWordFile', output: 'pdfWordFileName', type: 'pdf' },
    { input: 'mergeFiles', output: 'mergeFileName', type: 'pdf', multiple: true },
    { input: 'splitFile', output: 'splitFileName', type: 'pdf' }
  ];

  fileInputs.forEach(config => {
    const input = document.getElementById(config.input);
    const output = document.getElementById(config.output);

    if (!input || !output) return;

    let accumulatedFiles = [];

    input.addEventListener('change', () => {
      const incomingFiles = Array.from(input.files || []);

      if (incomingFiles.length === 0) {
        if (!config.multiple || accumulatedFiles.length === 0) {
          output.textContent = 'Ningún archivo seleccionado';
        }
        return;
      }

      const maxSize = config.type === 'pdf'
        ? 25 * 1024 * 1024
        : 15 * 1024 * 1024;

      const allowedType = config.type === 'pdf'
        ? file => file.type === 'application/pdf'
        : file => ['image/jpeg', 'image/png', 'image/webp'].includes(file.type);

      if (config.multiple) {
        for (const file of incomingFiles) {
          if (!allowedType(file) || file.size > maxSize) {
            alert(
              `El archivo "${file.name}" no es válido o supera el límite permitido de ${config.type === 'pdf' ? '25 MB' : '15 MB'}.`
            );
            continue;
          }

          const duplicate = accumulatedFiles.some(existing =>
            existing.name === file.name &&
            existing.size === file.size &&
            existing.lastModified === file.lastModified
          );

          if (duplicate) continue;

          if (accumulatedFiles.length >= 10) {
            alert('Puedes agregar un máximo de 10 archivos PDF.');
            break;
          }

          accumulatedFiles.push(file);
        }

        const transfer = new DataTransfer();
        accumulatedFiles.forEach(file => transfer.items.add(file));
        input.files = transfer.files;

        const totalSize = accumulatedFiles.reduce((sum, file) => sum + file.size, 0);
        output.textContent = accumulatedFiles.length
          ? `${accumulatedFiles.length} archivos seleccionados · ${formatBytes(totalSize)}`
          : 'Ningún archivo seleccionado';

        renderMergePreview(accumulatedFiles);
        return;
      }

      const invalidFile = incomingFiles.find(file =>
        !allowedType(file) || file.size > maxSize
      );

      if (invalidFile) {
        alert(
          `El archivo "${invalidFile.name}" no es válido o supera el límite permitido de ${config.type === 'pdf' ? '25 MB' : '15 MB'}.`
        );
        input.value = '';
        output.textContent = 'Ningún archivo seleccionado';
        return;
      }

      output.textContent =
        `${incomingFiles[0].name} · ${formatBytes(incomingFiles[0].size)}`;
    });
  });

  // DESCARGAR ARCHIVOS PROCESADOS
  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');

    link.href = url;
    link.download = filename;

    document.body.appendChild(link);
    link.click();
    link.remove();

    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // OBTENER NOMBRE DEL ARCHIVO
  function getFilename(response, fallback) {
    const disposition = response.headers.get('Content-Disposition');

    if (!disposition) return fallback;

    const match = disposition.match(/filename="?([^";]+)"?/i);

    return match ? match[1] : fallback;
  }

  // PROCESAR FORMULARIOS
  const forms = [
    {
      id: 'convertForm',
      message: 'convertMessage',
      fallback: 'nappix-convertida.png',
      success: '¡Imagen convertida correctamente!'
    },
    {
      id: 'compressForm',
      message: 'compressMessage',
      fallback: 'nappix-comprimida.jpg',
      success: '¡Imagen comprimida correctamente!'
    },
    {
      id: 'resizeForm',
      message: 'resizeMessage',
      fallback: 'nappix-redimensionada.jpg',
      success: '¡Imagen redimensionada correctamente!'
    },
    {
      id: 'pdfWordForm',
      message: 'pdfWordMessage',
      fallback: 'nappix-convertido.docx',
      success: '¡Tu documento Word está listo para descargar!'
    },
    {
      id: 'mergeForm',
      message: 'mergeMessage',
      fallback: 'nappix-pdf-unido.pdf',
      success: '¡Tus archivos PDF se han unido correctamente!'
    },
    {
      id: 'splitForm',
      message: 'splitMessage',
      fallback: 'nappix-pdf-dividido.pdf',
      success: '¡Tu PDF se ha dividido correctamente!'
    }
  ];

  forms.forEach(config => {
    const form = document.getElementById(config.id);
    const message = document.getElementById(config.message);

    if (!form || !message) return;

    form.addEventListener('submit', async event => {
      event.preventDefault();

      if (!form.reportValidity()) return;

      if (config.id === 'mergeForm') {
        const mergeInput = form.querySelector('#mergeFiles');
        if (!mergeInput || mergeInput.files.length < 2) {
          message.textContent = 'Agrega al menos 2 archivos PDF para unir.';
          message.className = 'form-message error';
          return;
        }
      }

      const button = form.querySelector('button[type="submit"]');

      const originalText = button
        ? button.textContent
        : 'Procesar';

      message.textContent = 'Procesando tu archivo...';
      message.className = 'form-message';

      if (button) {
        button.disabled = true;
        button.textContent = 'Procesando...';
      }

      try {
        const formData = new FormData(form);

        const response = await fetch(form.dataset.endpoint, {
          method: 'POST',
          body: formData
        });

        if (!response.ok) {
          let errorMessage = 'No se pudo procesar el archivo.';

          try {
            const errorData = await response.json();
            errorMessage = errorData.error || errorMessage;
          } catch (_) {}

          throw new Error(errorMessage);
        }

        const blob = await response.blob();

        if (!blob.size) {
          throw new Error('El archivo generado está vacío.');
        }

        const filename = getFilename(response, config.fallback);

        downloadBlob(blob, filename);

        message.textContent = config.success;
        message.className = 'form-message success';

      } catch (error) {
        console.error(`Error en ${config.id}:`, error);

        message.textContent =
          error.message || 'Ocurrió un error al procesar el archivo.';

        message.className = 'form-message error';

      } finally {
        if (button) {
          button.disabled = false;
          button.textContent = originalText;
        }
      }
    });
  });

});

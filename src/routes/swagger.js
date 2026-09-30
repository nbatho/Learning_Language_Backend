import { fileURLToPath } from 'node:url';
import swaggerUi from 'swagger-ui-express';

const specificationPath = fileURLToPath(new URL('../../docs/openapi.yaml', import.meta.url));

export function mountSwagger(app) {
  app.get('/openapi.yaml', (req, res) => {
    res.type('application/yaml').sendFile(specificationPath);
  });
  app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(null, {
    customSiteTitle: 'Learning Language API',
    swaggerOptions: {
      url: '/openapi.yaml',
      docExpansion: 'none',
    },
  }));
}
